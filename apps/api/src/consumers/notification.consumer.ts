import type { MetricsSink, ProcessedStore } from "@workspace/chassis"
import type { Prisma } from "@workspace/db"
import { ConsumerGroup, acceptEvent, type DomainEvent } from "@workspace/shared"
import { EventCollector, type OutboxWriter } from "../messaging/outbox.js"
import type { DeliveryScope } from "../modules/notifications/notification.delivery.js"
import type { NotificationService } from "../modules/notifications/notification.service.js"
import { notificationVisitor } from "../visitors/notification.visitor.js"
import { EventConsumer } from "./event-consumer.js"

// Decides who is told about an event (the visitor), has the notification built
// and delivered (factory, prototype, bridge), and records the notifications it
// created as events of their own, in the same transaction, so the socket server
// can push them to the recipient.
export class NotificationConsumer extends EventConsumer {
  readonly name = ConsumerGroup.NOTIFICATIONS

  constructor(
    store: ProcessedStore<Prisma.TransactionClient>,
    private readonly outbox: OutboxWriter,
    private readonly notifications: NotificationService,
    metrics?: MetricsSink
  ) {
    super(store, metrics)
  }

  protected async process(
    event: DomainEvent,
    tx: Prisma.TransactionClient
  ): Promise<void> {
    const intents = acceptEvent(event, notificationVisitor)
    if (intents.length === 0) return

    // A recipient who has since been removed (or never belonged to this
    // organization) gets nothing.
    const members = await tx.user.findMany({
      where: {
        id: { in: intents.map((intent) => intent.recipientId) },
        organizationId: event.organizationId,
      },
      select: { id: true },
    })
    const known = new Set(members.map((member) => member.id))

    const collector = new EventCollector(this.outbox)
    const scope: DeliveryScope = {
      tx,
      emit: (notificationEvent) => collector.emit(notificationEvent),
    }

    for (const intent of intents) {
      if (known.has(intent.recipientId)) {
        await this.notifications.deliver(scope, intent)
      }
    }
    await collector.flush(tx)
  }
}
