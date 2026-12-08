import { randomUUID } from "node:crypto"
import { currentTraceparent } from "@workspace/chassis"
import type { Prisma } from "@workspace/db"
import {
  domainEventSchema,
  type DomainEvent,
  type NewDomainEvent,
} from "@workspace/shared"
import { toJsonObject } from "../lib/json.js"

// Transactional outbox, writing side. An event is stored in the same database
// transaction as the change it describes, so the two succeed or fail together:
// there is no window where the data changed but the event was lost, or the
// event went out for a change that rolled back. The relay publishes the rows
// afterwards.
export class OutboxWriter {
  constructor(private readonly clock: () => Date = () => new Date()) {}

  // Completes what the producer supplies with the envelope (id, time, trace,
  // schema version) and checks the result against the shared contract, so a
  // producer that drifts from it fails here, in its own transaction, rather than
  // poisoning every consumer.
  build(input: NewDomainEvent): DomainEvent {
    return domainEventSchema.parse({
      ...input,
      id: randomUUID(),
      occurredAt: this.clock().toISOString(),
      traceparent: currentTraceparent(),
      schemaVersion: 1,
    })
  }

  async write(
    tx: Prisma.TransactionClient,
    events: readonly DomainEvent[]
  ): Promise<void> {
    if (events.length === 0) return
    await tx.outboxEvent.createMany({
      data: events.map((event) => ({
        id: event.id,
        type: event.type,
        organizationId: event.organizationId,
        aggregateType: event.aggregateType,
        aggregateId: event.aggregateId,
        actorId: event.actorId,
        payload: toJsonObject(event.payload),
        traceparent: event.traceparent,
        occurredAt: new Date(event.occurredAt),
      })),
    })
  }
}

// Collects the events of one unit of work and writes them together.
export class EventCollector {
  private readonly events: DomainEvent[] = []

  constructor(private readonly writer: OutboxWriter) {}

  emit(input: NewDomainEvent): DomainEvent {
    const event = this.writer.build(input)
    this.events.push(event)
    return event
  }

  get collected(): readonly DomainEvent[] {
    return this.events
  }

  async flush(tx: Prisma.TransactionClient): Promise<void> {
    await this.writer.write(tx, this.events)
  }
}
