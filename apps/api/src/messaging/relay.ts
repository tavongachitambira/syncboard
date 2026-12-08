import type {
  BackoffStrategy,
  MessageBroker,
  MetricsSink,
} from "@workspace/chassis"
import type { Prisma, PrismaClient } from "@workspace/db"
import {
  EVENT_STREAM,
  domainEventSchema,
  type DomainEvent,
} from "@workspace/shared"
import type { Logger } from "pino"

export type RelayOptions = {
  pollIntervalMs: number
  batchSize: number
  // Failed publishes of one event (the broker is reachable, the event is the
  // problem) before it is parked for a human.
  maxAttempts: number
  // The relay stops publishing while any consumer group is this far behind.
  highWatermark: number
  // Safety cap on the stream's size; see RedisStreamsBroker MAXLEN ~.
  streamMaxLength: number
  // Pause between polls after the database or broker failed.
  backoff: BackoffStrategy
}

export type RelayDependencies = {
  prisma: PrismaClient
  broker: MessageBroker
  metrics: MetricsSink
  logger: Logger
  options: RelayOptions
  now?: () => Date
}

export type TickResult = {
  published: number
  // Events that failed in a way specific to them (retried later or parked).
  failed: number
  // True when nothing was published because consumers are too far behind.
  paused: boolean
  // True when the broker could not be reached; the loop backs off.
  brokerDown: boolean
}

type OutboxRow = {
  id: string
  type: string
  organizationId: string
  aggregateType: string
  aggregateId: string
  actorId: string | null
  payload: unknown
  traceparent: string | null
  occurredAt: Date
  attempts: number
}

function toEvent(row: OutboxRow): DomainEvent | null {
  const parsed = domainEventSchema.safeParse({
    id: row.id,
    type: row.type,
    organizationId: row.organizationId,
    aggregateType: row.aggregateType,
    aggregateId: row.aggregateId,
    occurredAt: row.occurredAt.toISOString(),
    actorId: row.actorId,
    traceparent: row.traceparent,
    schemaVersion: 1,
    payload: row.payload,
  })
  return parsed.success ? parsed.data : null
}

function describe(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500)
}

// Transactional outbox, publishing side (microservices.io: Polling Publisher).
// Events were stored with the change that caused them; this reads the ones not
// yet published, in order, and puts them on the event stream.
//
//  * `FOR UPDATE SKIP LOCKED` lets several relays (one per API instance) work
//    side by side: each takes rows the others have not locked.
//  * An event is marked published only after the broker accepted it, so a crash
//    in between means it is published again, never lost (at-least-once).
//    Consumers deduplicate on the event id.
//  * Back pressure: the relay stops while a consumer group is too far behind, so
//    a slow consumer makes events accumulate in Postgres (cheap, durable)
//    instead of growing Redis memory without bound.
//  * Order is publish order within a batch. Concurrent relays or a retried event
//    can reorder events; consumers are written not to depend on order.
export class OutboxRelay {
  private running = false
  private loop: Promise<void> | undefined
  private wakeUp: (() => void) | undefined
  private lastLagReportAt = 0

  constructor(private readonly deps: RelayDependencies) {}

  start(): void {
    if (this.running) return
    this.running = true
    this.loop = this.run()
  }

  async stop(): Promise<void> {
    this.running = false
    this.wakeUp?.()
    await this.loop
  }

  // Ends the current wait so freshly committed events go out immediately.
  wake(): void {
    this.wakeUp?.()
  }

  // One pass: publish up to a batch of pending events.
  async tick(): Promise<TickResult> {
    const { broker, metrics, options } = this.deps

    if ((await broker.backlog(EVENT_STREAM)) >= options.highWatermark) {
      metrics.count("outbox_relay_paused_total")
      return { published: 0, failed: 0, paused: true, brokerDown: false }
    }

    return this.deps.prisma.$transaction((tx) => this.publishBatch(tx), {
      timeout: 30_000,
    })
  }

  private async publishBatch(
    tx: Prisma.TransactionClient
  ): Promise<TickResult> {
    const { broker, metrics, options } = this.deps
    const now = (this.deps.now ?? (() => new Date()))()

    const rows = await tx.$queryRaw<OutboxRow[]>`
      SELECT "id", "type", "organizationId", "aggregateType", "aggregateId",
             "actorId", "payload", "traceparent", "occurredAt", "attempts"
      FROM "OutboxEvent"
      WHERE "publishedAt" IS NULL
        AND "deadAt" IS NULL
        AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= ${now})
      ORDER BY "occurredAt", "id"
      LIMIT ${options.batchSize}
      FOR UPDATE SKIP LOCKED`

    const published: string[] = []
    let failed = 0
    let brokerDown = false

    for (const row of rows) {
      const event = toEvent(row)
      if (event === null) {
        // Not a valid event under the shared contract; no retry can fix it.
        await this.park(tx, row, "does not match the event contract", now)
        failed += 1
        continue
      }

      try {
        await broker.publish(
          EVENT_STREAM,
          { event: JSON.stringify(event), type: event.type },
          { maxLength: options.streamMaxLength }
        )
        published.push(row.id)
      } catch (error) {
        failed += 1
        // If the broker still answers, this event is the problem and counts
        // against it. If it does not, the broker is the problem: do not burn the
        // event's attempts (a long outage must not park healthy events), and
        // stop, since the rest would fail the same way.
        if (await this.brokerReachable()) {
          await this.recordFailure(tx, row, error, now)
        } else {
          brokerDown = true
          await tx.outboxEvent.update({
            where: { id: row.id },
            data: { lastError: describe(error) },
          })
          break
        }
      }
    }

    if (published.length > 0) {
      await tx.outboxEvent.updateMany({
        where: { id: { in: published } },
        data: { publishedAt: now },
      })
      metrics.count("outbox_published_total", {}, published.length)
    }

    return { published: published.length, failed, paused: false, brokerDown }
  }

  private async brokerReachable(): Promise<boolean> {
    try {
      await this.deps.broker.length(EVENT_STREAM)
      return true
    } catch {
      return false
    }
  }

  private async recordFailure(
    tx: Prisma.TransactionClient,
    row: OutboxRow,
    error: unknown,
    now: Date
  ): Promise<void> {
    const { options, metrics, logger } = this.deps
    const attempts = row.attempts + 1

    if (attempts >= options.maxAttempts) {
      await this.park(tx, row, describe(error), now, attempts)
      return
    }

    await tx.outboxEvent.update({
      where: { id: row.id },
      data: {
        attempts,
        lastError: describe(error),
        nextAttemptAt: new Date(
          now.getTime() + options.backoff.delayMs(attempts)
        ),
      },
    })
    metrics.count("outbox_failed_total", { outcome: "retry" })
    logger.warn(
      { eventId: row.id, type: row.type, attempts },
      "outbox publish failed"
    )
  }

  private async park(
    tx: Prisma.TransactionClient,
    row: OutboxRow,
    reason: string,
    now: Date,
    attempts = row.attempts
  ): Promise<void> {
    await tx.outboxEvent.update({
      where: { id: row.id },
      data: { attempts, lastError: reason, deadAt: now },
    })
    this.deps.metrics.count("outbox_failed_total", { outcome: "dead" })
    this.deps.logger.error(
      { eventId: row.id, type: row.type, attempts, reason },
      "outbox event parked"
    )
  }

  private async run(): Promise<void> {
    const { options, logger } = this.deps
    let consecutiveFailures = 0

    while (this.running) {
      try {
        const result = await this.tick()
        void this.reportLag()

        if (result.brokerDown) {
          consecutiveFailures += 1
          await this.wait(options.backoff.delayMs(consecutiveFailures))
        } else {
          consecutiveFailures = 0
          // A full batch means more is waiting: go again at once.
          if (!result.paused && result.published >= options.batchSize) continue
          await this.wait(options.pollIntervalMs)
        }
      } catch (error) {
        consecutiveFailures += 1
        logger.error({ error }, "outbox relay failed")
        await this.wait(options.backoff.delayMs(consecutiveFailures))
      }
    }
  }

  // Sleeps, but ends early on wake() or stop().
  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer)
        if (this.wakeUp === finish) this.wakeUp = undefined
        resolve()
      }
      const timer = setTimeout(finish, ms)
      this.wakeUp = finish
    })
  }

  // How old the oldest unpublished event is: the number to alert on, since a
  // growing value means events are not getting out.
  private async reportLag(): Promise<void> {
    const nowMs = Date.now()
    if (nowMs - this.lastLagReportAt < 10_000) return
    this.lastLagReportAt = nowMs

    try {
      const { _min } = await this.deps.prisma.outboxEvent.aggregate({
        _min: { occurredAt: true },
        where: { publishedAt: null, deadAt: null },
      })
      this.deps.metrics.gauge(
        "outbox_oldest_pending_seconds",
        _min.occurredAt === null
          ? 0
          : (nowMs - _min.occurredAt.getTime()) / 1000
      )
    } catch (error) {
      this.deps.logger.warn({ error }, "could not measure outbox lag")
    }
  }
}
