import {
  NotificationStatus,
  NotificationType,
  type NotificationSnapshot,
} from "@workspace/shared"
import { toJsonObject } from "../../lib/json.js"
import type { UnitOfWorkScope } from "../../messaging/unit-of-work.js"
import type { NotificationDraft } from "./notification.draft.js"

export type DeliveryScope = Pick<UnitOfWorkScope, "tx" | "emit">

// Bridge, implementation side: HOW a notification reaches the recipient.
// Channels know nothing about why the notification exists or how urgent it is.
export interface DeliveryChannel {
  deliver(
    scope: DeliveryScope,
    draft: NotificationDraft
  ): Promise<NotificationSnapshot>
}

// Stores the notification so the recipient finds it in their inbox
// (GET /notifications).
export class InboxChannel implements DeliveryChannel {
  async deliver(
    scope: DeliveryScope,
    draft: NotificationDraft
  ): Promise<NotificationSnapshot> {
    const row = await scope.tx.notification.create({
      data: {
        organizationId: draft.organizationId,
        recipientId: draft.recipientId,
        type: draft.type,
        payload: toJsonObject(draft.payload),
      },
    })
    return {
      id: row.id,
      type: draft.type,
      payload: { ...draft.payload },
      status: NotificationStatus.UNREAD,
      createdAt: row.createdAt.toISOString(),
      readAt: null,
    }
  }
}

// Decorator over another channel: after it has delivered, also announce the
// notification so the recipient's open sessions show it live (the socket server
// turns notification.created into a push to that user's room).
export class RealtimeChannel implements DeliveryChannel {
  constructor(private readonly inner: DeliveryChannel) {}

  async deliver(
    scope: DeliveryScope,
    draft: NotificationDraft
  ): Promise<NotificationSnapshot> {
    const notification = await this.inner.deliver(scope, draft)
    scope.emit({
      type: "notification.created",
      organizationId: draft.organizationId,
      aggregateType: "member",
      aggregateId: draft.recipientId,
      actorId: null,
      payload: { recipientId: draft.recipientId, notification },
    })
    return notification
  }
}

// Bridge, abstraction side: HOW IMPORTANT the notification is. A notifier holds
// a channel and delegates delivery to it, so urgency and channel vary
// independently: a new channel (email) works with every notifier, and a new
// kind of notifier works with every channel.
export abstract class Notifier {
  constructor(protected readonly channel: DeliveryChannel) {}

  abstract notify(
    scope: DeliveryScope,
    draft: NotificationDraft
  ): Promise<NotificationSnapshot>
}

// Informational: waits in the inbox until the recipient looks.
export class RoutineNotifier extends Notifier {
  notify(
    scope: DeliveryScope,
    draft: NotificationDraft
  ): Promise<NotificationSnapshot> {
    return this.channel.deliver(scope, draft)
  }
}

// Needs attention now: flagged urgent for the client to surface.
export class UrgentNotifier extends Notifier {
  notify(
    scope: DeliveryScope,
    draft: NotificationDraft
  ): Promise<NotificationSnapshot> {
    return this.channel.deliver(
      scope,
      draft.clone({ payload: { urgent: true } })
    )
  }
}

// Being assigned an incident is something to act on, so it is pushed live and
// flagged; being told an incident exists on a service you own is information.
// This is the one place that rule lives.
export function selectNotifier(
  draft: NotificationDraft,
  notifiers: { urgent: Notifier; routine: Notifier }
): Notifier {
  return draft.type === NotificationType.ASSIGNMENT
    ? notifiers.urgent
    : notifiers.routine
}
