import { z } from "zod"
import { ActivityType, IncidentStatus, Severity } from "../types/incident.ts"
import {
  NotificationStatus,
  NotificationType,
  UserRole,
} from "../types/user.ts"

// The domain event contract: what the API emits (through the outbox) and what
// consumers (audit, stats, notifications, the socket bridge) receive.
//
// Events are immutable facts in the past tense. Payloads carry enough state for
// a consumer to act without calling back, and never carry secrets or personal
// data a consumer does not need (no emails, no tokens).

const id = z.uuid()
const timestamp = z.iso.datetime()

const person = z.object({
  id,
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
})

const incidentSnapshot = z.object({
  id,
  organizationId: id,
  serviceId: id,
  title: z.string(),
  severity: z.enum(Severity),
  status: z.enum(IncidentStatus),
  version: z.number().int().positive(),
  assignees: z.array(person),
  createdAt: timestamp,
  updatedAt: timestamp,
  resolvedAt: timestamp.nullable(),
})

const commentSnapshot = z.object({
  id,
  incidentId: id,
  author: person,
  content: z.string(),
  createdAt: timestamp,
})

const activitySnapshot = z.object({
  id,
  incidentId: id,
  actor: person,
  type: z.enum(ActivityType),
  payload: z.record(z.string(), z.unknown()),
  createdAt: timestamp,
})

const serviceSnapshot = z.object({
  id,
  organizationId: id,
  name: z.string(),
  description: z.string().nullable(),
  ownerId: id,
  createdAt: timestamp,
  updatedAt: timestamp,
})

const organizationSnapshot = z.object({
  id,
  name: z.string(),
  slug: z.string(),
  createdAt: timestamp,
})

const notificationSnapshot = z.object({
  id,
  type: z.enum(NotificationType),
  payload: z.record(z.string(), z.unknown()),
  status: z.enum(NotificationStatus),
  createdAt: timestamp,
  readAt: timestamp.nullable(),
})

export const AggregateType = {
  INCIDENT: "incident",
  SERVICE: "service",
  MEMBER: "member",
  ORGANIZATION: "organization",
} as const
export type AggregateType = (typeof AggregateType)[keyof typeof AggregateType]

// Fields every event carries. `id` doubles as the idempotency key: consumers
// record it so a redelivered event is applied once.
const envelope = {
  id,
  organizationId: id,
  aggregateId: id,
  occurredAt: timestamp,
  actorId: id.nullable(),
  // W3C trace context of the request that caused the event, so the work done
  // by consumers joins the same trace.
  traceparent: z.string().nullable(),
  schemaVersion: z.literal(1),
}

function defineEvent<
  Type extends string,
  Aggregate extends AggregateType,
  Payload extends z.ZodType,
>(type: Type, aggregateType: Aggregate, payload: Payload) {
  return z.object({
    ...envelope,
    type: z.literal(type),
    aggregateType: z.literal(aggregateType),
    payload,
  })
}

const { INCIDENT, SERVICE, MEMBER, ORGANIZATION } = AggregateType
const statusPair = { from: z.enum(IncidentStatus), to: z.enum(IncidentStatus) }
const severityPair = { from: z.enum(Severity), to: z.enum(Severity) }
const rolePair = { from: z.enum(UserRole), to: z.enum(UserRole) }

export const domainEventSchema = z.discriminatedUnion("type", [
  defineEvent(
    "incident.created",
    INCIDENT,
    // The owner of the affected service is carried along so the notification
    // consumer can tell them without looking anything up.
    z.object({ incident: incidentSnapshot, serviceOwnerId: id })
  ),
  defineEvent(
    "incident.updated",
    INCIDENT,
    z.object({
      incident: incidentSnapshot,
      changes: z.array(z.enum(["title", "severity", "status"])),
    })
  ),
  defineEvent(
    "incident.status.changed",
    INCIDENT,
    z.object({ incidentId: id, ...statusPair, version: z.number().int() })
  ),
  defineEvent(
    "incident.severity.changed",
    INCIDENT,
    z.object({ incidentId: id, ...severityPair, version: z.number().int() })
  ),
  defineEvent(
    "incident.resolved",
    INCIDENT,
    z.object({ incident: incidentSnapshot, from: z.enum(IncidentStatus) })
  ),
  defineEvent(
    "incident.assignment.created",
    INCIDENT,
    z.object({
      incidentId: id,
      // Enough to write the notification without a lookup.
      incidentTitle: z.string(),
      severity: z.enum(Severity),
      assignee: person,
    })
  ),
  defineEvent(
    "incident.assignment.removed",
    INCIDENT,
    z.object({ incidentId: id, assignee: person })
  ),
  defineEvent(
    "incident.comment.created",
    INCIDENT,
    z.object({ comment: commentSnapshot })
  ),
  defineEvent(
    "incident.comment.updated",
    INCIDENT,
    z.object({ comment: commentSnapshot })
  ),
  defineEvent(
    "incident.comment.deleted",
    INCIDENT,
    z.object({ incidentId: id, commentId: id })
  ),
  defineEvent(
    "incident.activity.created",
    INCIDENT,
    z.object({ activity: activitySnapshot })
  ),
  defineEvent(
    "member.invited",
    ORGANIZATION,
    z.object({ invitationId: id, role: z.enum(UserRole) })
  ),
  defineEvent(
    "member.role.changed",
    MEMBER,
    z.object({ memberId: id, ...rolePair })
  ),
  defineEvent("member.removed", MEMBER, z.object({ memberId: id })),
  defineEvent(
    "service.created",
    SERVICE,
    z.object({ service: serviceSnapshot })
  ),
  defineEvent(
    "service.updated",
    SERVICE,
    z.object({ service: serviceSnapshot })
  ),
  defineEvent("service.deleted", SERVICE, z.object({ serviceId: id })),
  defineEvent(
    "organization.updated",
    ORGANIZATION,
    z.object({ organization: organizationSnapshot })
  ),
  defineEvent(
    "organization.registered",
    ORGANIZATION,
    z.object({ organizationId: id, ownerId: id })
  ),
  defineEvent(
    "notification.created",
    MEMBER,
    z.object({ recipientId: id, notification: notificationSnapshot })
  ),
  defineEvent("auth.login.succeeded", MEMBER, z.object({ userId: id })),
  defineEvent("auth.logout", MEMBER, z.object({ userId: id })),
])

export type DomainEvent = z.infer<typeof domainEventSchema>
export type DomainEventType = DomainEvent["type"]
export type EventOf<Type extends DomainEventType> = Extract<
  DomainEvent,
  { type: Type }
>

// What a producer supplies; the outbox fills in id, time, trace and version.
export type NewDomainEvent = {
  [Type in DomainEventType]: {
    type: Type
    organizationId: string
    aggregateType: EventOf<Type>["aggregateType"]
    aggregateId: string
    actorId: string | null
    payload: EventOf<Type>["payload"]
  }
}[DomainEventType]

export type IncidentSnapshot = z.infer<typeof incidentSnapshot>
export type CommentSnapshot = z.infer<typeof commentSnapshot>
export type ActivitySnapshot = z.infer<typeof activitySnapshot>
export type ServiceSnapshot = z.infer<typeof serviceSnapshot>
export type OrganizationSnapshot = z.infer<typeof organizationSnapshot>
export type NotificationSnapshot = z.infer<typeof notificationSnapshot>
export type PersonSnapshot = z.infer<typeof person>
