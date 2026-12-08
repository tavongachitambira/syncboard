import type { NotificationType, Severity } from "@workspace/shared"

// What the visitor decides: someone should be told something about an
// incident. Turning that into a stored, delivered notification is the job of
// the creators and notifiers in this module.
export type NotificationIntent = {
  organizationId: string
  recipientId: string
  type: NotificationType
  incidentId: string
  incidentTitle: string
  severity: Severity
  // Who caused it, so the recipient can see (and so nobody is notified of
  // their own action).
  actorId: string | null
}
