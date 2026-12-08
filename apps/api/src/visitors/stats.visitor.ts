import { IncidentStatus, type EventVisitor } from "@workspace/shared"

export const StatDimension = {
  // Incidents per status, all of them.
  STATUS: "status",
  // Unresolved incidents per severity.
  ACTIVE_SEVERITY: "active_severity",
} as const

export type StatDelta = {
  dimension: string
  key: string
  delta: number
}

const none: readonly StatDelta[] = []

// Visitor: how each domain event moves the dashboard counters. Every change is
// a +1/-1 delta on a counter, so applying the deltas in any order, or applying
// the set of events twice with duplicates removed, gives the same totals.
export const statsVisitor: EventVisitor<readonly StatDelta[]> = {
  "incident.created": (e) => {
    const { status, severity } = e.payload.incident
    return [
      { dimension: StatDimension.STATUS, key: status, delta: 1 },
      ...(status === IncidentStatus.RESOLVED
        ? []
        : [
            {
              dimension: StatDimension.ACTIVE_SEVERITY,
              key: severity,
              delta: 1,
            },
          ]),
    ]
  },
  "incident.updated": () => none,
  "incident.status.changed": (e) => [
    { dimension: StatDimension.STATUS, key: e.payload.from, delta: -1 },
    { dimension: StatDimension.STATUS, key: e.payload.to, delta: 1 },
  ],
  "incident.severity.changed": (e) => [
    {
      dimension: StatDimension.ACTIVE_SEVERITY,
      key: e.payload.from,
      delta: -1,
    },
    { dimension: StatDimension.ACTIVE_SEVERITY, key: e.payload.to, delta: 1 },
  ],
  // The status counters already moved with incident.status.changed; resolving
  // takes the incident out of the unresolved-by-severity counts.
  "incident.resolved": (e) => [
    {
      dimension: StatDimension.ACTIVE_SEVERITY,
      key: e.payload.incident.severity,
      delta: -1,
    },
  ],
  "incident.assignment.created": () => none,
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
