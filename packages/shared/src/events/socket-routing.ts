import { SocketEvents, type SocketEvent } from "../constants/events.ts"
import { Rooms } from "../constants/messaging.ts"
import type { DomainEvent } from "./schemas.ts"
import { acceptEvent, type EventVisitor } from "./visitor.ts"

// What the socket server should do for a domain event. Kept as data so the
// decision can be tested without a running Socket.IO server.

// Event ordering and de-duplication fields from the realtime architecture
// doc: clients ignore an event whose eventId they have already seen.
export type SocketMessage = {
  eventId: string
  timestamp: string
  organizationId: string
  resourceId: string
  data: unknown
}

export type SocketAction =
  | {
      kind: "emit"
      room: string
      event: SocketEvent
      message: SocketMessage
    }
  // Drop every connection in the room (used to evict a removed member).
  | { kind: "disconnect"; room: string }

type Source = Pick<DomainEvent, "id" | "organizationId" | "occurredAt">

const nothing: readonly SocketAction[] = []

function emit(
  room: string,
  event: SocketEvent,
  source: Source,
  resourceId: string,
  data: unknown
): readonly SocketAction[] {
  return [
    {
      kind: "emit",
      room,
      event,
      message: {
        eventId: source.id,
        timestamp: source.occurredAt,
        organizationId: source.organizationId,
        resourceId,
        data,
      },
    },
  ]
}

function toIncidentRoom(
  event: SocketEvent,
  source: Source,
  incidentId: string,
  data: unknown
): readonly SocketAction[] {
  return emit(
    Rooms.incident(source.organizationId, incidentId),
    event,
    source,
    incidentId,
    data
  )
}

// For changes that screens listing many incidents show: the event for the
// incident's own room, then a note to the organization that the incident
// changed. The note carries only the id, and the eventId of the event it
// comes from.
function toIncidentAndOrganization(
  event: SocketEvent,
  source: Source,
  incidentId: string,
  data: unknown
): readonly SocketAction[] {
  return [
    ...toIncidentRoom(event, source, incidentId, data),
    ...emit(
      Rooms.organization(source.organizationId),
      SocketEvents.INCIDENT_CHANGED,
      source,
      incidentId,
      { incidentId }
    ),
  ]
}

// Visitor: the routing table from domain events to rooms. Event names are the
// ones in constants/events.ts; the room carries the scope. Types without a
// socket event (service changes, auth events) are listed explicitly so that
// adding an event type forces a decision here.
export const socketRoutingVisitor: EventVisitor<readonly SocketAction[]> = {
  "incident.created": (e) =>
    emit(
      Rooms.organization(e.organizationId),
      SocketEvents.INCIDENT_CREATED,
      e,
      e.payload.incident.id,
      e.payload.incident
    ),
  "incident.updated": (e) =>
    toIncidentAndOrganization(
      SocketEvents.INCIDENT_UPDATED,
      e,
      e.payload.incident.id,
      e.payload
    ),
  "incident.status.changed": (e) =>
    toIncidentRoom(
      SocketEvents.INCIDENT_STATUS_CHANGED,
      e,
      e.payload.incidentId,
      e.payload
    ),
  "incident.severity.changed": (e) =>
    toIncidentRoom(
      SocketEvents.INCIDENT_SEVERITY_CHANGED,
      e,
      e.payload.incidentId,
      e.payload
    ),
  "incident.resolved": (e) =>
    toIncidentAndOrganization(
      SocketEvents.INCIDENT_RESOLVED,
      e,
      e.payload.incident.id,
      e.payload
    ),
  "incident.assignment.created": (e) =>
    toIncidentAndOrganization(
      SocketEvents.INCIDENT_ASSIGNMENT_CREATED,
      e,
      e.payload.incidentId,
      e.payload
    ),
  "incident.assignment.removed": (e) =>
    toIncidentAndOrganization(
      SocketEvents.INCIDENT_ASSIGNMENT_REMOVED,
      e,
      e.payload.incidentId,
      e.payload
    ),
  "incident.comment.created": (e) =>
    toIncidentRoom(
      SocketEvents.INCIDENT_COMMENT_CREATED,
      e,
      e.payload.comment.incidentId,
      e.payload.comment
    ),
  "incident.comment.updated": (e) =>
    toIncidentRoom(
      SocketEvents.INCIDENT_COMMENT_UPDATED,
      e,
      e.payload.comment.incidentId,
      e.payload.comment
    ),
  "incident.comment.deleted": (e) =>
    toIncidentRoom(
      SocketEvents.INCIDENT_COMMENT_DELETED,
      e,
      e.payload.incidentId,
      e.payload
    ),
  "incident.activity.created": (e) =>
    toIncidentRoom(
      SocketEvents.INCIDENT_ACTIVITY_CREATED,
      e,
      e.payload.activity.incidentId,
      e.payload.activity
    ),
  // The payload carries the invitation id and role, never the email address.
  "member.invited": (e) =>
    emit(
      Rooms.organization(e.organizationId),
      SocketEvents.MEMBER_INVITED,
      e,
      e.payload.invitationId,
      e.payload
    ),
  "member.role.changed": () => nothing,
  // A removed member's open connections must not outlive the membership.
  "member.removed": (e) => [
    { kind: "disconnect", room: Rooms.user(e.payload.memberId) },
  ],
  "service.created": () => nothing,
  "service.updated": () => nothing,
  "service.deleted": () => nothing,
  "organization.updated": () => nothing,
  "organization.registered": () => nothing,
  // Personal, so it goes to the recipient's own room rather than the
  // organization room the realtime doc lists: every member of the org would
  // otherwise receive everyone else's mentions and assignments.
  "notification.created": (e) =>
    emit(
      Rooms.user(e.payload.recipientId),
      SocketEvents.NOTIFICATION_CREATED,
      e,
      e.payload.notification.id,
      e.payload.notification
    ),
  "auth.login.succeeded": () => nothing,
  "auth.logout": () => nothing,
}

export function routeToSockets(event: DomainEvent): readonly SocketAction[] {
  return acceptEvent(event, socketRoutingVisitor)
}
