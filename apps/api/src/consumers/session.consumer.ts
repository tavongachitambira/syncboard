import type { MetricsSink, ProcessedStore } from "@workspace/chassis"
import type { Prisma } from "@workspace/db"
import { ConsumerGroup, type DomainEvent } from "@workspace/shared"
import { EventConsumer } from "./event-consumer.js"

// Ends a person's logins everywhere.
export interface SessionRevoker {
  revokeAll(userId: string): Promise<void>
}

// One participant in the removal of a member. Removing a member is a local
// transaction in the API (the row is deleted, `member.removed` is recorded); the
// rest happens in participants that each react to the event on their own: this
// one revokes the person's refresh tokens, and the socket server drops their
// open connections. No participant calls another, and none is waited for.
// That is a choreographed saga: each step is idempotent, retried until it
// works, and needs no compensation, because "removed" never has to be undone.
export class SessionConsumer extends EventConsumer {
  readonly name = ConsumerGroup.SESSIONS

  constructor(
    store: ProcessedStore<Prisma.TransactionClient>,
    private readonly revoker: SessionRevoker,
    metrics?: MetricsSink
  ) {
    super(store, metrics)
  }

  protected async process(
    event: DomainEvent,
    _tx: Prisma.TransactionClient
  ): Promise<void> {
    if (event.type !== "member.removed") return
    // Deleting tokens that are already gone is a no-op, so a redelivery after a
    // partial failure is safe.
    await this.revoker.revokeAll(event.payload.memberId)
  }
}
