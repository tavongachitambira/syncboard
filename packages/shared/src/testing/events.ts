import {
  AggregateType,
  domainEventSchema,
  type DomainEvent,
  type DomainEventType,
  type EventOf,
  type IncidentSnapshot,
  type NotificationSnapshot,
  type PersonSnapshot,
} from "../events/schemas.ts"

// Builders for tests: events and snapshots that satisfy the event contract, so
// a test states only what it cares about. Not part of the runtime API; import
// from "@workspace/shared/testing".

export const uuid = (): string => globalThis.crypto.randomUUID()

const now = (): string => new Date().toISOString()

export function person(
  overrides: Partial<PersonSnapshot> = {}
): PersonSnapshot {
  return {
    id: uuid(),
    displayName: "Test Person",
    avatarUrl: null,
    ...overrides,
  }
}

export function incidentSnapshot(
  overrides: Partial<IncidentSnapshot> = {}
): IncidentSnapshot {
  return {
    id: uuid(),
    organizationId: uuid(),
    serviceId: uuid(),
    title: "Checkout returns 500",
    severity: "HIGH",
    status: "OPEN",
    version: 1,
    assignees: [],
    createdAt: now(),
    updatedAt: now(),
    resolvedAt: null,
    ...overrides,
  }
}

export function notificationSnapshot(
  overrides: Partial<NotificationSnapshot> = {}
): NotificationSnapshot {
  return {
    id: uuid(),
    type: "ASSIGNMENT",
    payload: {},
    status: "UNREAD",
    createdAt: now(),
    readAt: null,
    ...overrides,
  }
}

// Which aggregate each event type belongs to. Typed per event type, so adding a
// type to the contract fails to compile here until it is listed.
const aggregateTypes: {
  [Type in DomainEventType]: EventOf<Type>["aggregateType"]
} = {
  "incident.created": AggregateType.INCIDENT,
  "incident.updated": AggregateType.INCIDENT,
  "incident.status.changed": AggregateType.INCIDENT,
  "incident.severity.changed": AggregateType.INCIDENT,
  "incident.resolved": AggregateType.INCIDENT,
  "incident.assignment.created": AggregateType.INCIDENT,
  "incident.assignment.removed": AggregateType.INCIDENT,
  "incident.comment.created": AggregateType.INCIDENT,
  "incident.comment.updated": AggregateType.INCIDENT,
  "incident.comment.deleted": AggregateType.INCIDENT,
  "incident.activity.created": AggregateType.INCIDENT,
  "member.invited": AggregateType.ORGANIZATION,
  "member.role.changed": AggregateType.MEMBER,
  "member.removed": AggregateType.MEMBER,
  "service.created": AggregateType.SERVICE,
  "service.updated": AggregateType.SERVICE,
  "service.deleted": AggregateType.SERVICE,
  "organization.updated": AggregateType.ORGANIZATION,
  "organization.registered": AggregateType.ORGANIZATION,
  "notification.created": AggregateType.MEMBER,
  "auth.login.succeeded": AggregateType.MEMBER,
  "auth.logout": AggregateType.MEMBER,
}

export type EnvelopeOverrides = Partial<
  Pick<
    EventOf<DomainEventType>,
    | "id"
    | "organizationId"
    | "aggregateId"
    | "occurredAt"
    | "actorId"
    | "traceparent"
  >
>

function isEventOfType<Type extends DomainEventType>(
  event: DomainEvent,
  type: Type
): event is EventOf<Type> {
  return event.type === type
}

// A valid event of the given type. Envelope fields default to fresh values. The
// result is parsed with the real contract, so a fixture that drifts from the
// schema fails loudly in the test that uses it instead of passing silently.
export function buildEvent<Type extends DomainEventType>(
  type: Type,
  payload: EventOf<Type>["payload"],
  envelope: EnvelopeOverrides = {}
): EventOf<Type> {
  const event = domainEventSchema.parse({
    id: uuid(),
    organizationId: uuid(),
    aggregateId: uuid(),
    occurredAt: now(),
    actorId: null,
    traceparent: null,
    schemaVersion: 1,
    ...envelope,
    type,
    aggregateType: aggregateTypes[type],
    payload,
  })

  if (!isEventOfType(event, type)) {
    throw new Error(`Built a ${event.type} event, expected ${type}`)
  }
  return event
}
