import { NotificationType } from "@workspace/shared"
import { NotificationDraft } from "./notification.draft.js"
import type { NotificationIntent } from "./notification.intent.js"

// Factory Method: every kind of notification is built by its own creator, but
// callers only know `createDraft(intent)`. The creator decides which template
// to start from and what goes into the payload, so adding a kind of
// notification means adding a creator, not another branch where notifications
// are built.
export abstract class NotificationCreator {
  abstract createDraft(intent: NotificationIntent): NotificationDraft
}

export class AssignmentNotificationCreator extends NotificationCreator {
  private readonly template = new NotificationDraft(
    NotificationType.ASSIGNMENT,
    { kind: "incident.assigned" }
  )

  createDraft(intent: NotificationIntent): NotificationDraft {
    return this.template.clone({
      organizationId: intent.organizationId,
      recipientId: intent.recipientId,
      payload: {
        incidentId: intent.incidentId,
        title: intent.incidentTitle,
        severity: intent.severity,
        assignedById: intent.actorId,
      },
    })
  }
}

export class IncidentCreatedNotificationCreator extends NotificationCreator {
  private readonly template = new NotificationDraft(
    NotificationType.INCIDENT_CREATED,
    { kind: "incident.created" }
  )

  createDraft(intent: NotificationIntent): NotificationDraft {
    return this.template.clone({
      organizationId: intent.organizationId,
      recipientId: intent.recipientId,
      payload: {
        incidentId: intent.incidentId,
        title: intent.incidentTitle,
        severity: intent.severity,
        createdById: intent.actorId,
      },
    })
  }
}

// One entry per NotificationType, so adding a type to the shared contract
// fails the build here until someone decides how it is created. MENTION has no
// creator because nothing produces mentions yet (comments are not parsed for
// them).
export const notificationCreators: Record<
  NotificationType,
  NotificationCreator | undefined
> = {
  [NotificationType.ASSIGNMENT]: new AssignmentNotificationCreator(),
  [NotificationType.INCIDENT_CREATED]: new IncidentCreatedNotificationCreator(),
  [NotificationType.MENTION]: undefined,
}
