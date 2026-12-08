import type { MessageBroker, MetricsSink } from "@workspace/chassis"
import type { PrismaClient } from "@workspace/db"
import { EVENT_STREAM } from "@workspace/shared"
import type { Logger } from "pino"
import type { SagaOrchestrator } from "../sagas/saga.js"

// Command: a maintenance job is an object that can be scheduled, queued, run
// on any instance and triggered by hand, without the code that does the
// scheduling knowing what any job does.
export type MaintenanceTask = {
  name: string
  everyMs: number
  // What it did, as counts, for the log and the job's result.
  run(): Promise<Record<string, number>>
}

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

// Deletes in small batches so one run never holds a long lock or writes a huge
// amount of WAL, and stops after a bounded amount of work; the next run
// continues.
async function deleteInBatches(
  deleteBatch: (limit: number) => Promise<number>,
  batchSize = 1_000,
  maxBatches = 100
): Promise<number> {
  let total = 0
  for (let batch = 0; batch < maxBatches; batch++) {
    const deleted = await deleteBatch(batchSize)
    total += deleted
    if (deleted < batchSize) break
  }
  return total
}

// Published events are kept for a while for debugging and then removed, so the
// outbox stays small and the relay's poll stays fast. Parked (dead) events are
// kept: someone has to look at them.
export function outboxCleanup(
  prisma: PrismaClient,
  retentionDays: number,
  now: () => Date = () => new Date()
): MaintenanceTask {
  return {
    name: "outbox-cleanup",
    everyMs: HOUR_MS,
    run: async () => {
      const cutoff = new Date(now().getTime() - retentionDays * DAY_MS)
      const deleted = await deleteInBatches(
        (limit) =>
          prisma.$executeRaw`
          DELETE FROM "OutboxEvent"
          WHERE "id" IN (
            SELECT "id" FROM "OutboxEvent"
            WHERE "publishedAt" IS NOT NULL AND "publishedAt" < ${cutoff}
            LIMIT ${limit})`
      )
      return { deleted }
    },
  }
}

// The dedupe ledger only has to outlive the longest time a message can still
// be redelivered. The retention is the same as the outbox's, which is far
// longer than that.
export function processedMessageCleanup(
  prisma: PrismaClient,
  retentionDays: number,
  now: () => Date = () => new Date()
): MaintenanceTask {
  return {
    name: "processed-message-cleanup",
    everyMs: HOUR_MS,
    run: async () => {
      const cutoff = new Date(now().getTime() - retentionDays * DAY_MS)
      const deleted = await deleteInBatches(
        (limit) =>
          prisma.$executeRaw`
          DELETE FROM "ProcessedMessage"
          WHERE ("consumer", "messageId") IN (
            SELECT "consumer", "messageId" FROM "ProcessedMessage"
            WHERE "processedAt" < ${cutoff}
            LIMIT ${limit})`
      )
      return { deleted }
    },
  }
}

// Rolls back registrations that stopped half way (see SagaOrchestrator).
export function sagaRecovery(
  orchestrator: SagaOrchestrator,
  staleAfterMs = 2 * 60 * 1000
): MaintenanceTask {
  return {
    name: "saga-recovery",
    everyMs: 60 * 1000,
    run: () => orchestrator.recover(staleAfterMs),
  }
}

type DriftRow = {
  organizationId: string
  dimension: string
  key: string
  actual: number
  stored: number
}

// The dashboard counters are a read model fed by events; this compares them
// with what the incidents table says. It can only judge when no event is in
// flight, so it stands down whenever the outbox or a consumer has work left.
// A drift that persists across runs means a consumer is losing events or a code
// path changes incidents without recording an event.
export function statsDriftCheck(deps: {
  prisma: PrismaClient
  broker: MessageBroker
  metrics: MetricsSink
  logger: Logger
}): MaintenanceTask {
  const { prisma, broker, metrics, logger } = deps
  return {
    name: "stats-drift-check",
    everyMs: 15 * 60 * 1000,
    run: async (): Promise<Record<string, number>> => {
      const inOutbox = await prisma.outboxEvent.count({
        where: { publishedAt: null, deadAt: null },
      })
      if (inOutbox > 0 || (await broker.backlog(EVENT_STREAM)) > 0) {
        return { skipped: 1 }
      }

      const drifted = await prisma.$queryRaw<DriftRow[]>`
        WITH actual AS (
          SELECT "organizationId", 'status' AS "dimension", "status"::text AS "key", COUNT(*)::int AS "count"
          FROM "Incident"
          GROUP BY "organizationId", "status"
          UNION ALL
          SELECT "organizationId", 'active_severity', "severity"::text, COUNT(*)::int
          FROM "Incident"
          WHERE "status" <> 'RESOLVED'
          GROUP BY "organizationId", "severity"
        )
        SELECT COALESCE(a."organizationId", s."organizationId") AS "organizationId",
               COALESCE(a."dimension", s."dimension") AS "dimension",
               COALESCE(a."key", s."key") AS "key",
               COALESCE(a."count", 0)::int AS "actual",
               COALESCE(s."count", 0)::int AS "stored"
        FROM actual a
        FULL OUTER JOIN "IncidentStat" s
          ON s."organizationId" = a."organizationId"
         AND s."dimension" = a."dimension"
         AND s."key" = a."key"
        WHERE COALESCE(a."count", 0) <> COALESCE(s."count", 0)
        LIMIT 100`

      metrics.gauge("incident_stats_drift_cells", drifted.length)
      if (drifted.length > 0) {
        logger.warn(
          { sample: drifted.slice(0, 10) },
          "incident statistics differ from the incidents table"
        )
      }
      return { drifted: drifted.length }
    },
  }
}
