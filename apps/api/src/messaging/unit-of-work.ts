import type { Prisma, PrismaClient } from "@workspace/db"
import type {
  ActivitySnapshot,
  ActivityType,
  DomainEvent,
  NewDomainEvent,
} from "@workspace/shared"
import { toJsonObject } from "../lib/json.js"
import type { EventBus } from "./event-bus.js"
import { EventCollector, type OutboxWriter } from "./outbox.js"

export type ActivityInput = {
  organizationId: string
  incidentId: string
  actorId: string
  type: ActivityType
  payload: Record<string, unknown>
}

// What a unit of work can do besides plain queries on `tx`.
export type UnitOfWorkScope = {
  tx: Prisma.TransactionClient
  // Records a domain event. It is written to the outbox with the rest of the
  // transaction and announced to in-process observers after the commit.
  emit(event: NewDomainEvent): DomainEvent
  // Appends to the incident's activity trail and announces it.
  recordActivity(input: ActivityInput): Promise<ActivitySnapshot>
}

// Facade over the three things every state change has to do together: open a
// transaction, keep the audit trail of what happened to an incident, and record
// the domain events in the outbox. Services call run() and say what changed;
// the ordering, the atomicity and the after-commit notification are decided
// here once rather than repeated (and eventually got wrong) in each service.
export class UnitOfWork {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly outbox: OutboxWriter,
    private readonly bus: EventBus,
    private readonly timeoutMs = 10_000
  ) {}

  async run<T>(work: (scope: UnitOfWorkScope) => Promise<T>): Promise<T> {
    const collector = new EventCollector(this.outbox)

    const result = await this.prisma.$transaction(
      async (tx) => {
        const scope: UnitOfWorkScope = {
          tx,
          emit: (event) => collector.emit(event),
          recordActivity: (input) => recordActivity(tx, collector, input),
        }
        const value = await work(scope)
        await collector.flush(tx)
        return value
      },
      { timeout: this.timeoutMs }
    )

    // Only reached when the transaction committed.
    for (const event of collector.collected) this.bus.publish(event)
    return result
  }
}

async function recordActivity(
  tx: Prisma.TransactionClient,
  collector: EventCollector,
  input: ActivityInput
): Promise<ActivitySnapshot> {
  const activity = await tx.activity.create({
    data: {
      incidentId: input.incidentId,
      actorId: input.actorId,
      type: input.type,
      payload: toJsonObject(input.payload),
    },
    include: {
      actor: { select: { id: true, displayName: true, avatarUrl: true } },
    },
  })

  const snapshot: ActivitySnapshot = {
    id: activity.id,
    incidentId: activity.incidentId,
    actor: activity.actor,
    type: input.type,
    payload: input.payload,
    createdAt: activity.createdAt.toISOString(),
  }

  collector.emit({
    type: "incident.activity.created",
    organizationId: input.organizationId,
    aggregateType: "incident",
    aggregateId: input.incidentId,
    actorId: input.actorId,
    payload: { activity: snapshot },
  })
  return snapshot
}
