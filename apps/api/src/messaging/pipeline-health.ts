import {
  ProbeCheck,
  type HealthCheck,
  type MessageBroker,
} from "@workspace/chassis"
import type { PrismaClient } from "@workspace/db"
import { EVENT_STREAM } from "@workspace/shared"

export type PipelineThresholds = {
  // The oldest unpublished event may wait this long before the pipeline is
  // reported degraded.
  maxOutboxAgeSeconds: number
  // Entries a consumer group may be behind before it is reported degraded.
  maxBacklog: number
}

// The event pipeline as a health check: events are getting out of the outbox
// and consumers are keeping up. It is non-critical on purpose. The API still
// answers requests while the pipeline is behind (events wait safely in
// Postgres), so a lagging pipeline must page someone, not take the instance
// out of the load balancer.
export function eventPipelineHealth(
  prisma: PrismaClient,
  broker: MessageBroker,
  thresholds: PipelineThresholds
): HealthCheck {
  return new ProbeCheck(
    "event-pipeline",
    async () => {
      const [oldest, parked, backlog] = await Promise.all([
        prisma.outboxEvent.aggregate({
          _min: { occurredAt: true },
          where: { publishedAt: null, deadAt: null },
        }),
        prisma.outboxEvent.count({ where: { deadAt: { not: null } } }),
        broker.backlog(EVENT_STREAM),
      ])

      const oldestAgeSeconds =
        oldest._min.occurredAt === null
          ? 0
          : Math.round((Date.now() - oldest._min.occurredAt.getTime()) / 1000)

      if (oldestAgeSeconds > thresholds.maxOutboxAgeSeconds) {
        throw new Error(
          `outbox is ${oldestAgeSeconds}s behind (limit ${thresholds.maxOutboxAgeSeconds}s)`
        )
      }
      if (backlog > thresholds.maxBacklog) {
        throw new Error(
          `consumers are ${backlog} events behind (limit ${thresholds.maxBacklog})`
        )
      }
      return { oldestPendingSeconds: oldestAgeSeconds, backlog, parked }
    },
    { critical: false, timeoutMs: 3_000 }
  )
}
