import type { MetricsSink } from "@workspace/chassis"
import type { Prisma, PrismaClient } from "@workspace/db"
import type { Logger } from "pino"

// A step of a business transaction that spans things one database transaction
// cannot cover (here: Postgres and Redis). It does something, and knows how to
// undo it.
export type SagaStep<Context extends Undo, Undo> = {
  name: string
  execute(context: Context): Promise<void>
  // Undoes the step. Called when a later step failed, and when a crashed saga
  // is cleaned up, so it must cope with the step never having run, with having
  // run only in part, and with being called twice.
  compensate?(undo: Undo): Promise<void>
}

// What is needed to recover a saga when the process that ran it is gone: a
// small, secret-free description of what the steps created. It is stored with
// the saga.
export type SagaData = Record<string, string>

// Anything the orchestrator can clean up after, whatever its context type.
export interface RecoverableSaga {
  readonly type: string
  undoFromData(
    data: unknown,
    startedSteps: number,
    onStepUndone: (stepsLeft: number) => Promise<void>
  ): Promise<void>
}

export class Saga<
  Context extends Undo,
  Undo extends SagaData,
> implements RecoverableSaga {
  constructor(
    readonly type: string,
    readonly steps: readonly SagaStep<Context, Undo>[],
    // Rebuilds what compensation needs from the stored data, or null when the
    // data is not usable.
    private readonly restore: (data: unknown) => Undo | null
  ) {}

  async undoFromData(
    data: unknown,
    startedSteps: number,
    onStepUndone: (stepsLeft: number) => Promise<void>
  ): Promise<void> {
    const undo = this.restore(data)
    if (undo === null) {
      throw new Error(`Saga data for ${this.type} cannot be read`)
    }
    await this.undo(undo, startedSteps, onStepUndone)
  }

  // Compensates the started steps, last first. `onStepUndone` reports progress
  // so that an interrupted clean-up resumes below the steps already undone.
  async undo(
    undo: Undo,
    startedSteps: number,
    onStepUndone: (stepsLeft: number) => Promise<void>
  ): Promise<void> {
    for (let index = startedSteps - 1; index >= 0; index--) {
      await this.steps[index]?.compensate?.(undo)
      await onStepUndone(index)
    }
  }
}

function describe(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500)
}

export type OrchestratorOptions = {
  prisma: PrismaClient
  metrics: MetricsSink
  logger: Logger
  // Clean-up attempts before a saga is parked as FAILED for a human.
  maxCompensationAttempts?: number
}

// Orchestration-based saga (microservices.io: Saga). One component runs the
// steps in order and, if one fails, runs the compensations of the steps that
// started, in reverse. Its progress is written to SagaInstance before each
// step, so a process that dies half way leaves a record the recovery sweep can
// clean up: nothing is left half done without anyone knowing.
//
// Contrast with the choreographed saga for removing a member: there, no
// component is in charge; each participant reacts to the same event.
export class SagaOrchestrator {
  private readonly maxAttempts: number
  private readonly recoverable = new Map<string, RecoverableSaga>()

  constructor(private readonly options: OrchestratorOptions) {
    this.maxAttempts = options.maxCompensationAttempts ?? 5
  }

  // Makes a saga type known to the recovery sweep.
  register(saga: RecoverableSaga): this {
    this.recoverable.set(saga.type, saga)
    return this
  }

  // Runs every step. If one fails the started steps are compensated and the
  // original error is thrown, so the caller reports the failure and nothing is
  // left behind.
  async run<Context extends Undo, Undo extends SagaData>(
    saga: Saga<Context, Undo>,
    undo: Undo,
    context: Context
  ): Promise<void> {
    const { prisma, metrics } = this.options
    const instance = await prisma.sagaInstance.create({
      data: { type: saga.type, params: undo },
      select: { id: true },
    })

    let started = 0
    try {
      for (const [index, step] of saga.steps.entries()) {
        // Written before the step runs: a crash inside the step must find it
        // listed among those to compensate.
        started = index + 1
        await prisma.sagaInstance.update({
          where: { id: instance.id },
          data: { step: started },
        })
        await step.execute(context)
      }
    } catch (error) {
      await this.compensate(saga, instance.id, undo, started, error)
      throw error
    }

    await prisma.sagaInstance.update({
      where: { id: instance.id },
      data: { state: "COMPLETED" },
    })
    metrics.count("sagas_total", { type: saga.type, outcome: "completed" })
  }

  private async compensate<Context extends Undo, Undo extends SagaData>(
    saga: Saga<Context, Undo>,
    id: string,
    undo: Undo,
    started: number,
    cause: unknown
  ): Promise<void> {
    const { prisma, metrics, logger } = this.options

    try {
      await prisma.sagaInstance.update({
        where: { id },
        data: { state: "COMPENSATING", lastError: describe(cause) },
      })
      await saga.undo(undo, started, async (stepsLeft) => {
        await prisma.sagaInstance.update({
          where: { id },
          data: { step: stepsLeft },
        })
      })
      await prisma.sagaInstance.update({
        where: { id },
        data: { state: "COMPENSATED" },
      })
      metrics.count("sagas_total", { type: saga.type, outcome: "compensated" })
    } catch (error) {
      // Could not clean up now (a dependency is down). The saga stays
      // COMPENSATING and the recovery sweep carries on from the same point.
      logger.error(
        { error, sagaId: id, type: saga.type },
        "saga compensation failed, left for recovery"
      )
    }
  }

  // The recovery sweep. Finds sagas that stopped making progress (their process
  // crashed, or a clean-up failed) and finishes cleaning them up.
  //
  // A saga still RUNNING after `staleAfterMs` is rolled back, not resumed: the
  // caller that was waiting on it has long since had an error or no answer at
  // all, so the registration it was making must not appear later.
  async recover(
    staleAfterMs: number,
    now: Date = new Date()
  ): Promise<{ recovered: number; failed: number }> {
    const { prisma } = this.options
    const cutoff = new Date(now.getTime() - staleAfterMs)

    const stale = await prisma.sagaInstance.findMany({
      where: {
        state: { in: ["RUNNING", "COMPENSATING"] },
        updatedAt: { lt: cutoff },
      },
      orderBy: { updatedAt: "asc" },
      take: 50,
    })

    let recovered = 0
    let failed = 0
    for (const instance of stale) {
      const saga = this.recoverable.get(instance.type)
      if (saga === undefined) continue

      // Compare-and-set on updatedAt: of several sweeps looking at the same
      // saga, only one gets to clean it up. The claim moves updatedAt too, so a
      // sweep that looks afterwards finds the saga fresh and leaves it alone
      // until it has made no progress for `staleAfterMs`. That is also how a
      // sweep that dies half way is replaced: the next one takes over then.
      const claimed = await prisma.sagaInstance.updateMany({
        where: { id: instance.id, updatedAt: instance.updatedAt },
        data: { state: "COMPENSATING", attempts: { increment: 1 } },
      })
      if (claimed.count === 0) continue

      if (await this.cleanUp(saga, instance)) recovered += 1
      else failed += 1
    }
    return { recovered, failed }
  }

  private async cleanUp(
    saga: RecoverableSaga,
    instance: {
      id: string
      type: string
      step: number
      params: Prisma.JsonValue
      attempts: number
    }
  ): Promise<boolean> {
    const { prisma, metrics, logger } = this.options

    try {
      await saga.undoFromData(
        instance.params,
        instance.step,
        async (stepsLeft) => {
          await prisma.sagaInstance.update({
            where: { id: instance.id },
            data: { step: stepsLeft },
          })
        }
      )
      await prisma.sagaInstance.update({
        where: { id: instance.id },
        data: { state: "COMPENSATED" },
      })
      metrics.count("sagas_total", {
        type: instance.type,
        outcome: "recovered",
      })
      return true
    } catch (error) {
      // `attempts` was incremented when the sweep claimed the saga.
      const exhausted = instance.attempts + 1 >= this.maxAttempts
      await prisma.sagaInstance.update({
        where: { id: instance.id },
        data: {
          lastError: describe(error),
          ...(exhausted && { state: "FAILED" }),
        },
      })
      if (exhausted) {
        metrics.count("sagas_total", { type: instance.type, outcome: "failed" })
        logger.error(
          { error, sagaId: instance.id, type: instance.type },
          "saga could not be cleaned up and needs attention"
        )
      }
      return false
    }
  }
}
