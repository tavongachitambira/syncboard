// ─── Status & Severity ────────────────────────────────────────────────────────

export const IncidentStatus = {
  OPEN: "OPEN",
  INVESTIGATING: "INVESTIGATING",
  MITIGATING: "MITIGATING",
  RESOLVED: "RESOLVED",
} as const
export type IncidentStatus =
  (typeof IncidentStatus)[keyof typeof IncidentStatus]

export const Severity = {
  CRITICAL: "CRITICAL",
  HIGH: "HIGH",
  MEDIUM: "MEDIUM",
  LOW: "LOW",
} as const
export type Severity = (typeof Severity)[keyof typeof Severity]

// ─── OpState ──────────────────────────────────────────────────────────────────
// Mirrors the Prisma OpState enum in packages/db/prisma/schema.prisma.
// PENDING  → persisted, not yet in a snapshot
// CONFIRMED → acknowledged and durable
// FAILED   → rejected by the server; client must discard and re-sync

export const OpState = {
  PENDING: "PENDING",
  CONFIRMED: "CONFIRMED",
  FAILED: "FAILED",
} as const
export type OpState = (typeof OpState)[keyof typeof OpState]

// ─── Activity ─────────────────────────────────────────────────────────────────

export const ActivityType = {
  INCIDENT_CREATED: "INCIDENT_CREATED",
  TITLE_CHANGED: "TITLE_CHANGED",
  STATUS_CHANGED: "STATUS_CHANGED",
  SEVERITY_CHANGED: "SEVERITY_CHANGED",
  ASSIGNED: "ASSIGNED",
  UNASSIGNED: "UNASSIGNED",
  COMMENT_ADDED: "COMMENT_ADDED",
  RESOLVED: "RESOLVED",
} as const
export type ActivityType = (typeof ActivityType)[keyof typeof ActivityType]

// ─── Response Types ───────────────────────────────────────────────────────────

export type AssigneeResponse = {
  id: string
  displayName: string
  avatarUrl: string | null
}

export type IncidentResponse = {
  id: string
  organizationId: string
  serviceId: string
  title: string
  severity: Severity
  status: IncidentStatus
  version: number
  assignees: AssigneeResponse[]
  createdAt: string
  updatedAt: string
  resolvedAt: string | null
}

export type CommentResponse = {
  id: string
  incidentId: string
  author: {
    id: string
    displayName: string
    avatarUrl: string | null
  }
  content: string
  createdAt: string
}

export type ActivityResponse = {
  id: string
  incidentId: string
  actor: {
    id: string
    displayName: string
    avatarUrl: string | null
  }
  type: ActivityType
  payload: Record<string, unknown>
  createdAt: string
}

// Dashboard counters, served from a read model kept up to date by events (see
// the stats consumer), so they are cheap to read and may trail writes by a
// moment.
export type IncidentStatsResponse = {
  // All incidents, resolved or not.
  total: number
  // Incidents that are not resolved.
  active: number
  byStatus: Record<IncidentStatus, number>
  activeBySeverity: Record<Severity, number>
}

export type IncidentHistoryEntry = {
  activityId: string
  type: ActivityType
  actorId: string
  at: string
  // The incident as it stood right after this step.
  state: {
    title: string
    severity: Severity
    status: IncidentStatus
    assigneeIds: string[]
  }
}

// An incident's timeline, derived by replaying its activity trail.
export type IncidentHistoryResponse = {
  timeline: IncidentHistoryEntry[]
  // Whether replaying the trail reproduces the stored incident. Null when the
  // trail cannot be replayed (an incident created before the trail recorded
  // everything needed).
  consistent: boolean | null
  // The fields in which the two disagree.
  differences: string[]
}
