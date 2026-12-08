import { randomUUID } from "node:crypto"
import pino from "pino"
import { describe, expect, it } from "vitest"
import { z } from "zod"
import type { Labels, MetricsSink } from "@workspace/chassis"
import { Saga, SagaOrchestrator, type SagaStep } from "../../src/sagas/saga.js"
import { rejection } from "../support/thrown.js"
import { componentTestsEnabled, db, redis } from "./support/world.js"

// The orchestrator against a real Postgres and a real Redis, with steps shaped
// like the registration saga: one writes an organization row, one a Redis key,
// one announces. What matters here is the saga's own bookkeeping (SagaInstance)
// and its recovery sweep, which only a real database can show.

type Undo = { organizationId: string; sessionKey: string }
type Context = Undo & { failAt?: string }

const undoShape = z.object({
  organizationId: z.string(),
  sessionKey: z.string(),
})

class Metrics implements MetricsSink {
  readonly counts: { name: string; labels: Labels }[] = []
  count(name: string, labels: Labels = {}): void {
    this.counts.push({ name, labels })
  }
  gauge(): void {}
  observe(): void {}
  outcomes(): string[] {
    return this.counts
      .filter((entry) => entry.name === "sagas_total")
      .map((entry) => String(entry.labels["outcome"]))
  }
}

type Behaviour = {
  // Makes the compensation of this step fail while it returns true.
  failCompensation?: (step: string) => boolean
  compensated?: string[]
}

function setup(behaviour: Behaviour = {}, maxCompensationAttempts?: number) {
  const type = `test-saga-${randomUUID()}`
  const metrics = new Metrics()

  const step = (
    name: string,
    execute: (context: Context) => Promise<void>,
    compensate: (undo: Undo) => Promise<void>
  ): SagaStep<Context, Undo> => ({
    name,
    execute: async (context) => {
      if (context.failAt === name) throw new Error(`${name} failed`)
      await execute(context)
    },
    compensate: async (undo) => {
      if (behaviour.failCompensation?.(name) === true) {
        throw new Error(`${name} cannot be undone right now`)
      }
      await compensate(undo)
      behaviour.compensated?.push(name)
    },
  })

  const saga = new Saga<Context, Undo>(
    type,
    [
      step(
        "create-organization",
        async ({ organizationId }) => {
          await db().organization.create({
            data: {
              id: organizationId,
              name: "Saga test",
              slug: `saga-${organizationId}`,
            },
          })
        },
        async ({ organizationId }) => {
          await db().organization.deleteMany({ where: { id: organizationId } })
        }
      ),
      step(
        "start-session",
        async ({ sessionKey }) => {
          await redis().set(sessionKey, "1")
        },
        async ({ sessionKey }) => {
          await redis().del(sessionKey)
        }
      ),
      step(
        "announce",
        () => Promise.resolve(),
        () => Promise.resolve()
      ),
    ],
    (data) => {
      const parsed = undoShape.safeParse(data)
      return parsed.success ? parsed.data : null
    }
  )

  const orchestrator = new SagaOrchestrator({
    prisma: db(),
    metrics,
    logger: pino({ level: "silent" }),
    ...(maxCompensationAttempts !== undefined && { maxCompensationAttempts }),
  }).register(saga)

  const undo = (): Undo => ({
    organizationId: randomUUID(),
    sessionKey: `test-saga-session:${randomUUID()}`,
  })

  const exists = async (undoOf: Undo) => ({
    organization:
      (await db().organization.count({
        where: { id: undoOf.organizationId },
      })) === 1,
    session: (await redis().exists(undoOf.sessionKey)) === 1,
  })

  const instanceOf = (id: string) =>
    db().sagaInstance.findUniqueOrThrow({ where: { id } })

  // A saga that was running when its process died, `step` steps in, with the
  // effects of those steps in place.
  async function crashed(step: number) {
    const undoOf = undo()
    if (step >= 1) {
      await db().organization.create({
        data: {
          id: undoOf.organizationId,
          name: "Saga test",
          slug: `saga-${undoOf.organizationId}`,
        },
      })
    }
    if (step >= 2) await redis().set(undoOf.sessionKey, "1")
    const instance = await db().sagaInstance.create({
      data: { type, state: "RUNNING", step, params: undoOf },
    })
    return { undoOf, id: instance.id }
  }

  // A moment far enough ahead for a sweep to find the saga stale. Right for one
  // sweep at a time. A claim stamps updatedAt with the real clock, so on this
  // clock a saga that was just claimed is still stale to the next sweep; for
  // sweeps that overlap, use `goneStale` and the real clock.
  const later = (): Date => new Date(Date.now() + 10 * 60_000)

  // Makes the saga look as if it last made progress ten minutes ago, in real
  // time, so that a sweep using the real clock finds it stale.
  const goneStale = (id: string) =>
    db().sagaInstance.update({
      where: { id },
      data: { updatedAt: new Date(Date.now() - 10 * 60_000) },
    })

  return {
    type,
    saga,
    orchestrator,
    metrics,
    undo,
    exists,
    instanceOf,
    crashed,
    later,
    goneStale,
  }
}

describe.skipIf(!componentTestsEnabled)("an orchestrated saga", () => {
  it("runs its steps and records that it completed", async () => {
    const { orchestrator, saga, undo, exists, instanceOf, metrics } = setup()
    const undoOf = undo()

    await orchestrator.run(saga, undoOf, { ...undoOf })

    expect(await exists(undoOf)).toEqual({ organization: true, session: true })
    const [instance] = await db().sagaInstance.findMany({
      where: { type: saga.type },
    })
    expect(instance).toMatchObject({
      state: "COMPLETED",
      step: 3,
      params: undoOf,
    })
    expect((await instanceOf(instance?.id ?? "")).state).toBe("COMPLETED")
    expect(metrics.outcomes()).toEqual(["completed"])
  })

  it("undoes what a later step left behind, and reports the original failure", async () => {
    const compensated: string[] = []
    const { orchestrator, saga, undo, exists, metrics } = setup({ compensated })
    const undoOf = undo()

    const failure = await rejection(() =>
      orchestrator.run(saga, undoOf, { ...undoOf, failAt: "announce" })
    )

    expect(failure).toMatchObject({ message: "announce failed" })
    // Last step first; the failed step is compensated too (it may have got
    // part of the way).
    expect(compensated).toEqual([
      "announce",
      "start-session",
      "create-organization",
    ])
    expect(await exists(undoOf)).toEqual({
      organization: false,
      session: false,
    })
    const [instance] = await db().sagaInstance.findMany({
      where: { type: saga.type },
    })
    expect(instance).toMatchObject({
      state: "COMPENSATED",
      step: 0,
      lastError: "announce failed",
    })
    expect(metrics.outcomes()).toEqual(["compensated"])
  })

  it("copes with compensating a step that never got to do anything", async () => {
    const { orchestrator, saga, undo, exists } = setup()
    const undoOf = undo()

    const failure = await rejection(() =>
      orchestrator.run(saga, undoOf, {
        ...undoOf,
        failAt: "create-organization",
      })
    )

    expect(failure).toMatchObject({ message: "create-organization failed" })
    expect(await exists(undoOf)).toEqual({
      organization: false,
      session: false,
    })
    expect(
      await db().sagaInstance.count({
        where: { type: saga.type, state: "COMPENSATED" },
      })
    ).toBe(1)
  })
})

describe.skipIf(!componentTestsEnabled)("the recovery sweep", () => {
  it("cleans up a saga whose process died half way", async () => {
    const { orchestrator, crashed, exists, instanceOf, later, metrics } =
      setup()
    const { undoOf, id } = await crashed(2)
    expect(await exists(undoOf)).toEqual({ organization: true, session: true })

    const result = await orchestrator.recover(60_000, later())

    expect(result).toEqual({ recovered: 1, failed: 0 })
    expect(await exists(undoOf)).toEqual({
      organization: false,
      session: false,
    })
    expect(await instanceOf(id)).toMatchObject({
      state: "COMPENSATED",
      step: 0,
      attempts: 1,
    })
    expect(metrics.outcomes()).toEqual(["recovered"])
  })

  it("leaves a saga alone while it may still be running", async () => {
    const { orchestrator, crashed, exists, instanceOf } = setup()
    const { undoOf, id } = await crashed(2)

    const result = await orchestrator.recover(60_000)

    expect(result).toEqual({ recovered: 0, failed: 0 })
    expect(await exists(undoOf)).toEqual({ organization: true, session: true })
    expect((await instanceOf(id)).state).toBe("RUNNING")
  })

  it("leaves alone a saga of a type it has not been told about", async () => {
    const { crashed, exists, instanceOf, later } = setup()
    const { undoOf, id } = await crashed(2)
    const stranger = setup().orchestrator

    const result = await stranger.recover(60_000, later())

    expect(result).toEqual({ recovered: 0, failed: 0 })
    expect(await exists(undoOf)).toEqual({ organization: true, session: true })
    expect((await instanceOf(id)).state).toBe("RUNNING")
  })

  it("resumes below the steps it already undid when a clean-up was interrupted", async () => {
    let redisDown = true
    const compensated: string[] = []
    const { orchestrator, crashed, exists, instanceOf, later } = setup({
      failCompensation: (step) => redisDown && step === "start-session",
      compensated,
    })
    const { undoOf, id } = await crashed(2)

    const first = await orchestrator.recover(60_000, later())

    expect(first).toEqual({ recovered: 0, failed: 1 })
    expect(await instanceOf(id)).toMatchObject({
      state: "COMPENSATING",
      step: 2,
      attempts: 1,
      lastError: "start-session cannot be undone right now",
    })
    // Nothing was half undone: the organization is still there.
    expect(await exists(undoOf)).toEqual({ organization: true, session: true })

    redisDown = false
    const second = await orchestrator.recover(60_000, later())

    expect(second).toEqual({ recovered: 1, failed: 0 })
    expect(compensated).toEqual(["start-session", "create-organization"])
    expect(await exists(undoOf)).toEqual({
      organization: false,
      session: false,
    })
    expect(await instanceOf(id)).toMatchObject({
      state: "COMPENSATED",
      attempts: 2,
    })
  })

  it("parks a saga that cannot be cleaned up after enough attempts, for a person to look at", async () => {
    const { orchestrator, crashed, exists, instanceOf, later, metrics } = setup(
      { failCompensation: () => true },
      2
    )
    const { undoOf, id } = await crashed(1)

    await orchestrator.recover(60_000, later())
    expect((await instanceOf(id)).state).toBe("COMPENSATING")
    await orchestrator.recover(60_000, later())

    expect(await instanceOf(id)).toMatchObject({ state: "FAILED", attempts: 2 })
    expect(metrics.outcomes()).toContain("failed")
    // The sweep no longer touches it.
    expect(await orchestrator.recover(60_000, later())).toEqual({
      recovered: 0,
      failed: 0,
    })
    expect((await exists(undoOf)).organization).toBe(true)
  })

  it("lets only one of several sweeps clean up the same saga", async () => {
    const compensated: string[] = []
    const { orchestrator, crashed, exists, instanceOf, goneStale } = setup({
      compensated,
    })
    const { undoOf, id } = await crashed(2)
    // Stale in real time and swept on the real clock, as in production: a
    // sweep that looks after another has claimed the saga finds it fresh, and
    // one that looked before is turned away by the compare-and-set. (A clock
    // injected ahead would call the claimed saga stale again and let a slow
    // sweep claim it a second time.)
    await goneStale(id)

    const results = await Promise.all(
      Array.from({ length: 4 }, () => orchestrator.recover(60_000))
    )

    expect(results.reduce((sum, result) => sum + result.recovered, 0)).toBe(1)
    expect(compensated).toEqual(["start-session", "create-organization"])
    expect(await exists(undoOf)).toEqual({
      organization: false,
      session: false,
    })
    expect((await instanceOf(id)).state).toBe("COMPENSATED")
  })
})
