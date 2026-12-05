import { parseTraceparent } from "@workspace/chassis"
import type { Prisma } from "@workspace/db"
import { ConsumerGroup, acceptEvent, type DomainEvent } from "@workspace/shared"
import { toJsonObject } from "../lib/json.js"
import { auditVisitor } from "../visitors/audit.visitor.js"
import { EventConsumer } from "./event-consumer.js"
import { organizationExists } from "./support.js"

// Audit logging (microservices.io): who did what, to which resource, when, and
// under which request, written to an append-only table by a consumer rather
// than by each service. A service cannot forget to audit, and auditing never
// slows or fails the request: it happens afterwards, and is retried until it
// succeeds.
export class AuditConsumer extends EventConsumer {
  readonly name = ConsumerGroup.AUDIT

  protected async process(
    event: DomainEvent,
    tx: Prisma.TransactionClient
  ): Promise<void> {
    const entry = acceptEvent(event, auditVisitor)
    if (entry === null) return
    if (!(await organizationExists(tx, event.organizationId))) return

    await tx.auditLog.create({
      data: {
        // The event id is the row id: a second write of the same event could
        // never produce a second row, whatever the dedupe ledger says.
        id: event.id,
        organizationId: event.organizationId,
        actorId: event.actorId,
        action: event.type,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId,
        metadata: toJsonObject(entry.metadata),
        traceId: parseTraceparent(event.traceparent)?.traceId ?? null,
        occurredAt: new Date(event.occurredAt),
      },
    })
  }
}
