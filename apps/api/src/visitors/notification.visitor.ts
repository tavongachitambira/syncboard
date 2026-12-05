import type { EventVisitor } from "@workspace/shared"
import { NotificationType } from "@workspace/shared"
import type { NotificationIntent } from "../modules/notifications/notification.intent.js"

const none: readonly NotificationIntent[] = []

// Visitor: who, if anyone, is told about each domain event. Nobody is notified
// of their own action.
export const notificationVisitor: EventVisitor<readonly NotificationIntent[]> =
  {
    "incident.created": (e) => {
      const { incident, serviceOwnerId } = e.payload
      const base = {
        organizationId: e.organizationId,
        incidentId: incident.id,
        incidentTitle: incident.title,
        severity: incident.severity,
        actorId: e.actorId,
      }

      const assigneeIds = incident.assignees
        .map((assignee) => assignee.id)
        .filter((id) => id !== e.actorId)

      const intents: NotificationIntent[] = assigneeIds.map((recipientId) => ({
        ...base,
        recipientId,
        type: NotificationType.ASSIGNMENT,
      }))

      // The service's owner hears about it unless they already did as an
      // assignee, or they are the one who created it.
      if (
        serviceOwnerId !== e.actorId &&
        !assigneeIds.includes(serviceOwnerId)
      ) {
        intents.push({
          ...base,
          recipientId: serviceOwnerId,
          type: NotificationType.INCIDENT_CREATED,
        })
      }
      return intents
    },
    "incident.updated": () => none,
    "incident.status.changed": () => none,
    "incident.severity.changed": () => none,
    "incident.resolved": () => none,
    "incident.assignment.created": (e) =>
      e.payload.assignee.id === e.actorId
        ? none
        : [
            {
              organizationId: e.organizationId,
              recipientId: e.payload.assignee.id,
              type: NotificationType.ASSIGNMENT,
              incidentId: e.payload.incidentId,
              incidentTitle: e.payload.incidentTitle,
              severity: e.payload.severity,
              actorId: e.actorId,
            },
          ],
    "incident.assignment.removed": () => none,
    "incident.comment.created": () => none,
    "incident.comment.updated": () => none,
    "incident.comment.deleted": () => none,
    "incident.activity.created": () => none,
    "member.invited": () => none,
    "member.role.changed": () => none,
    "member.removed": () => none,
    "service.created": () => none,
    "service.updated": () => none,
    "service.deleted": () => none,
    "organization.updated": () => none,
    "organization.registered": () => none,
    "notification.created": () => none,
    "auth.login.succeeded": () => none,
    "auth.logout": () => none,
  }
