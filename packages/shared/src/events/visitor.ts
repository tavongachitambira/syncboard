import type { DomainEvent, DomainEventType, EventOf } from "./schemas.ts"

// Visitor pattern for domain events.
//
// The event types form a closed family of plain data objects. Operations over
// the whole family (route to sockets, write an audit entry, update statistics,
// decide who to notify) each live in their own visitor instead of a switch
// scattered through the code base. The compiler requires a visitor to say what
// it does for every event type, so adding an event type to the contract fails
// the build of every operation that has not decided how to treat it.
export type EventVisitor<Result> = {
  [Type in DomainEventType]: (event: EventOf<Type>) => Result
}

// Double dispatch: picks the visitor method matching the event's type. The
// switch is written out (rather than indexing the visitor by `event.type`)
// because that is the form TypeScript can check without a cast, and the
// `never` assignment makes a missing case a compile error.
export function acceptEvent<Result>(
  event: DomainEvent,
  visitor: EventVisitor<Result>
): Result {
  switch (event.type) {
    case "incident.created":
      return visitor["incident.created"](event)
    case "incident.updated":
      return visitor["incident.updated"](event)
    case "incident.status.changed":
      return visitor["incident.status.changed"](event)
    case "incident.severity.changed":
      return visitor["incident.severity.changed"](event)
    case "incident.resolved":
      return visitor["incident.resolved"](event)
    case "incident.assignment.created":
      return visitor["incident.assignment.created"](event)
    case "incident.assignment.removed":
      return visitor["incident.assignment.removed"](event)
    case "incident.comment.created":
      return visitor["incident.comment.created"](event)
    case "incident.comment.updated":
      return visitor["incident.comment.updated"](event)
    case "incident.comment.deleted":
      return visitor["incident.comment.deleted"](event)
    case "incident.activity.created":
      return visitor["incident.activity.created"](event)
    case "member.invited":
      return visitor["member.invited"](event)
    case "member.role.changed":
      return visitor["member.role.changed"](event)
    case "member.removed":
      return visitor["member.removed"](event)
    case "service.created":
      return visitor["service.created"](event)
    case "service.updated":
      return visitor["service.updated"](event)
    case "service.deleted":
      return visitor["service.deleted"](event)
    case "organization.updated":
      return visitor["organization.updated"](event)
    case "organization.registered":
      return visitor["organization.registered"](event)
    case "notification.created":
      return visitor["notification.created"](event)
    case "auth.login.succeeded":
      return visitor["auth.login.succeeded"](event)
    case "auth.logout":
      return visitor["auth.logout"](event)
    default:
      return assertNever(event)
  }
}

function assertNever(event: never): never {
  throw new Error(`Unhandled event type: ${JSON.stringify(event)}`)
}

// For operations that care about only a few event types: the listed handlers
// are used and every other type goes to `otherwise`. Still a complete
// visitor, so it can be passed anywhere an EventVisitor is expected.
export function visitorWithDefault<Result>(
  handlers: Partial<EventVisitor<Result>>,
  otherwise: (event: DomainEvent) => Result
): EventVisitor<Result> {
  return {
    "incident.created": handlers["incident.created"] ?? otherwise,
    "incident.updated": handlers["incident.updated"] ?? otherwise,
    "incident.status.changed": handlers["incident.status.changed"] ?? otherwise,
    "incident.severity.changed":
      handlers["incident.severity.changed"] ?? otherwise,
    "incident.resolved": handlers["incident.resolved"] ?? otherwise,
    "incident.assignment.created":
      handlers["incident.assignment.created"] ?? otherwise,
    "incident.assignment.removed":
      handlers["incident.assignment.removed"] ?? otherwise,
    "incident.comment.created":
      handlers["incident.comment.created"] ?? otherwise,
    "incident.comment.updated":
      handlers["incident.comment.updated"] ?? otherwise,
    "incident.comment.deleted":
      handlers["incident.comment.deleted"] ?? otherwise,
    "incident.activity.created":
      handlers["incident.activity.created"] ?? otherwise,
    "member.invited": handlers["member.invited"] ?? otherwise,
    "member.role.changed": handlers["member.role.changed"] ?? otherwise,
    "member.removed": handlers["member.removed"] ?? otherwise,
    "service.created": handlers["service.created"] ?? otherwise,
    "service.updated": handlers["service.updated"] ?? otherwise,
    "service.deleted": handlers["service.deleted"] ?? otherwise,
    "organization.updated": handlers["organization.updated"] ?? otherwise,
    "organization.registered": handlers["organization.registered"] ?? otherwise,
    "notification.created": handlers["notification.created"] ?? otherwise,
    "auth.login.succeeded": handlers["auth.login.succeeded"] ?? otherwise,
    "auth.logout": handlers["auth.logout"] ?? otherwise,
  }
}
