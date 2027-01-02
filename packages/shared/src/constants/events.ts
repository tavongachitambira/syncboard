// Event name constants for every Socket.IO event in the system.
//
// Convention: domain.action  — pure dot notation, no colon prefixes.
// Scoping is provided by the room, not the event name:
//   organization:{organizationId}  — org-wide events
//   incident:{organizationId}:{incidentId} — incident-specific and presence events

export const SocketEvents = {
  // ── Connection ─────────────────────────────────────────────────────────────
  // Server -> client when the access token expires. The client refreshes via
  // /auth/refresh and reconnects.
  AUTH_EXPIRED: "auth.expired",

  // ── Client -> server ───────────────────────────────────────────────────────
  // Subscribe to / unsubscribe from one incident's room. Payload:
  // { incidentId }; the server acknowledges with a SocketAck.
  INCIDENT_JOIN: "incident.join",
  INCIDENT_LEAVE: "incident.leave",

  // ── Organization room ─────────────────────────────────────────────────────
  INCIDENT_CREATED: "incident.created",
  // Something a list of incidents shows has changed. Carries only the id; the
  // detail goes to the incident's own room.
  INCIDENT_CHANGED: "incident.changed",
  MEMBER_INVITED: "member.invited",
  NOTIFICATION_CREATED: "notification.created",

  // ── Incident room — lifecycle ─────────────────────────────────────────────
  INCIDENT_UPDATED: "incident.updated",
  INCIDENT_STATUS_CHANGED: "incident.status.changed",
  INCIDENT_SEVERITY_CHANGED: "incident.severity.changed",
  INCIDENT_RESOLVED: "incident.resolved",

  // ── Incident room — assignments ───────────────────────────────────────────
  INCIDENT_ASSIGNMENT_CREATED: "incident.assignment.created",
  INCIDENT_ASSIGNMENT_REMOVED: "incident.assignment.removed",

  // ── Incident room — comments ──────────────────────────────────────────────
  INCIDENT_COMMENT_CREATED: "incident.comment.created",
  INCIDENT_COMMENT_UPDATED: "incident.comment.updated",
  INCIDENT_COMMENT_DELETED: "incident.comment.deleted",

  // ── Incident room — activity ──────────────────────────────────────────────
  INCIDENT_ACTIVITY_CREATED: "incident.activity.created",

  // ── Presence (incident room) ──────────────────────────────────────────────
  PRESENCE_JOINED: "presence.joined",
  PRESENCE_LEFT: "presence.left",
  PRESENCE_UPDATED: "presence.updated",

  // ── Yjs collaboration (incident room) ────────────────────────────────────
  DOCUMENT_CONNECTED: "document.connected",
  DOCUMENT_UPDATED: "document.updated",
  DOCUMENT_SNAPSHOT_SAVED: "document.snapshot.saved",
  DOCUMENT_SYNCED: "document.synced",
} as const

export type SocketEvent = (typeof SocketEvents)[keyof typeof SocketEvents]
