import type { EventVisitor } from "@workspace/shared"

export type AuditEntry = {
  resourceType: string
  resourceId: string
  // Identifiers and what changed, never content: no comment text, no emails.
  metadata: Record<string, unknown>
}

// Visitor: how each domain event is written to the audit log. Returning null
// means the event is not an action worth auditing: the activity timeline
// already is the record of an incident's activity, a notification is a
// consequence of an event that is audited itself, and some events only
// describe a change another event already records.
export const auditVisitor: EventVisitor<AuditEntry | null> = {
  "incident.created": (e) => ({
    resourceType: "incident",
    resourceId: e.payload.incident.id,
    metadata: {
      serviceId: e.payload.incident.serviceId,
      severity: e.payload.incident.severity,
      title: e.payload.incident.title,
    },
  }),
  "incident.updated": (e) => ({
    resourceType: "incident",
    resourceId: e.payload.incident.id,
    metadata: { changes: e.payload.changes },
  }),
  // Finer-grained views of a change that incident.updated or incident.resolved
  // already audits: one action, one audit entry.
  "incident.status.changed": () => null,
  "incident.severity.changed": () => null,
  "incident.resolved": (e) => ({
    resourceType: "incident",
    resourceId: e.payload.incident.id,
    metadata: { from: e.payload.from },
  }),
  "incident.assignment.created": (e) => ({
    resourceType: "incident",
    resourceId: e.payload.incidentId,
    metadata: { assigneeId: e.payload.assignee.id },
  }),
  "incident.assignment.removed": (e) => ({
    resourceType: "incident",
    resourceId: e.payload.incidentId,
    metadata: { assigneeId: e.payload.assignee.id },
  }),
  "incident.comment.created": (e) => ({
    resourceType: "comment",
    resourceId: e.payload.comment.id,
    metadata: { incidentId: e.payload.comment.incidentId },
  }),
  "incident.comment.updated": (e) => ({
    resourceType: "comment",
    resourceId: e.payload.comment.id,
    metadata: { incidentId: e.payload.comment.incidentId },
  }),
  "incident.comment.deleted": (e) => ({
    resourceType: "comment",
    resourceId: e.payload.commentId,
    metadata: { incidentId: e.payload.incidentId },
  }),
  "incident.activity.created": () => null,
  "member.invited": (e) => ({
    resourceType: "invitation",
    resourceId: e.payload.invitationId,
    metadata: { role: e.payload.role },
  }),
  "member.role.changed": (e) => ({
    resourceType: "member",
    resourceId: e.payload.memberId,
    metadata: { from: e.payload.from, to: e.payload.to },
  }),
  "member.removed": (e) => ({
    resourceType: "member",
    resourceId: e.payload.memberId,
    metadata: {},
  }),
  "service.created": (e) => ({
    resourceType: "service",
    resourceId: e.payload.service.id,
    metadata: { name: e.payload.service.name },
  }),
  "service.updated": (e) => ({
    resourceType: "service",
    resourceId: e.payload.service.id,
    metadata: { name: e.payload.service.name },
  }),
  "service.deleted": (e) => ({
    resourceType: "service",
    resourceId: e.payload.serviceId,
    metadata: {},
  }),
  "organization.updated": (e) => ({
    resourceType: "organization",
    resourceId: e.payload.organization.id,
    metadata: { name: e.payload.organization.name },
  }),
  "organization.registered": (e) => ({
    resourceType: "organization",
    resourceId: e.payload.organizationId,
    metadata: { ownerId: e.payload.ownerId },
  }),
  "notification.created": () => null,
  "auth.login.succeeded": (e) => ({
    resourceType: "user",
    resourceId: e.payload.userId,
    metadata: {},
  }),
  "auth.logout": (e) => ({
    resourceType: "user",
    resourceId: e.payload.userId,
    metadata: {},
  }),
}
