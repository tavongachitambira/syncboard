import type { Prisma } from "@workspace/db"
import { ConsumerGroup, acceptEvent, type DomainEvent } from "@workspace/shared"
import { statsVisitor } from "../visitors/stats.visitor.js"
import { EventConsumer } from "./event-consumer.js"
import { organizationExists } from "./support.js"

// CQRS, query side. Dashboard counters are kept as a denormalized table,
// updated from the same events that describe the changes, so reading the
// dashboard is a primary-key scan of a handful of rows instead of COUNT(*) over
// every incident on every request.
//
// Every update is `count = count + delta` in one statement, so concurrent
// consumers and out-of-order events converge on the same totals.
export class StatsConsumer extends EventConsumer {
  readonly name = ConsumerGroup.STATS

  protected async process(
    event: DomainEvent,
    tx: Prisma.TransactionClient
  ): Promise<void> {
    const deltas = acceptEvent(event, statsVisitor)
    if (deltas.length === 0) return
    if (!(await organizationExists(tx, event.organizationId))) return

    const now = new Date()
    for (const { dimension, key, delta } of deltas) {
      await tx.$executeRaw`
        INSERT INTO "IncidentStat" ("organizationId", "dimension", "key", "count", "updatedAt")
        VALUES (${event.organizationId}, ${dimension}, ${key}, ${delta}, ${now})
        ON CONFLICT ("organizationId", "dimension", "key")
        DO UPDATE SET "count" = "IncidentStat"."count" + EXCLUDED."count",
                      "updatedAt" = EXCLUDED."updatedAt"`
    }
  }
}
