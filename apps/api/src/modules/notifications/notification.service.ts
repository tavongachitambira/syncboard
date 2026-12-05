import type { NotificationSnapshot } from "@workspace/shared"
import {
  InboxChannel,
  RealtimeChannel,
  RoutineNotifier,
  UrgentNotifier,
  selectNotifier,
  type DeliveryScope,
  type Notifier,
} from "./notification.delivery.js"
import { notificationCreators } from "./notification.creators.js"
import type { NotificationIntent } from "./notification.intent.js"

// Turns an intent into a stored, delivered notification: the creator for its
// type builds the draft, the notifier chosen for the draft delivers it.
export class NotificationService {
  private readonly notifiers: { urgent: Notifier; routine: Notifier }

  constructor() {
    const inbox = new InboxChannel()
    this.notifiers = {
      urgent: new UrgentNotifier(new RealtimeChannel(inbox)),
      routine: new RoutineNotifier(inbox),
    }
  }

  async deliver(
    scope: DeliveryScope,
    intent: NotificationIntent
  ): Promise<NotificationSnapshot | null> {
    const creator = notificationCreators[intent.type]
    if (creator === undefined) return null

    const draft = creator.createDraft(intent)
    return selectNotifier(draft, this.notifiers).notify(scope, draft)
  }
}
