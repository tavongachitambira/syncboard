import {
  ActivityType,
  IncidentStatus,
  Severity,
  type ActivityType as ActivityTypeName,
} from "@workspace/shared"
import { z } from "zod"

// An incident's history, derived by replaying its activity trail.
//
// This is a read-only view in the spirit of event sourcing, not event sourcing:
// the incidents table remains the source of truth and activities are written
// alongside it. Replaying them gives (a) the incident's state after each step,
// for a timeline, and (b) an independent derivation of its current state to
// compare with the stored row. A mismatch means something changed an incident
// without recording it, which is the kind of bug that is otherwise invisible.

export type ReplayedState = {
  title: string
  severity: Severity
  status: IncidentStatus
  assigneeIds: string[]
}

export type ActivityRecord = {
  id: string
  type: ActivityTypeName
  actorId: string
  payload: unknown
  createdAt: Date
}

export type TimelineEntry = {
  activityId: string
  type: ActivityTypeName
  actorId: string
  at: string
  state: ReplayedState
}

const severity = z.enum(Severity)
const status = z.enum(IncidentStatus)

const created = z.object({
  title: z.string(),
  severity,
  // Absent in incidents created before assignees were recorded.
  assigneeIds: z.array(z.string()).optional(),
})
const titleChanged = z.object({ to: z.string() })
const severityChanged = z.object({ to: severity })
const statusChanged = z.object({ to: status })
const assignment = z.object({ userId: z.string() })

export type Replay = {
  timeline: TimelineEntry[]
  // The state after the last step; null when the trail cannot be replayed
  // (it does not start with creation, or an entry is malformed).
  final: ReplayedState | null
  // Whether the trail knows who was assigned at creation.
  assigneesKnown: boolean
}

function chronological(a: ActivityRecord, b: ActivityRecord): number {
  return (
    a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)
  )
}

export function replay(activities: readonly ActivityRecord[]): Replay {
  const timeline: TimelineEntry[] = []
  let state: ReplayedState | null = null
  let assigneesKnown = false

  for (const activity of [...activities].sort(chronological)) {
    if (activity.type === ActivityType.COMMENT_ADDED) continue

    if (activity.type === ActivityType.INCIDENT_CREATED) {
      const parsed = created.safeParse(activity.payload)
      if (!parsed.success) return { timeline, final: null, assigneesKnown }
      assigneesKnown = parsed.data.assigneeIds !== undefined
      state = {
        title: parsed.data.title,
        severity: parsed.data.severity,
        status: IncidentStatus.OPEN,
        assigneeIds: parsed.data.assigneeIds ?? [],
      }
    } else if (state === null) {
      // A change with no creation before it: the start of the trail is missing.
      return { timeline, final: null, assigneesKnown }
    } else {
      const next = applyChange(state, activity)
      if (next === null) return { timeline, final: null, assigneesKnown }
      state = next
    }

    timeline.push({
      activityId: activity.id,
      type: activity.type,
      actorId: activity.actorId,
      at: activity.createdAt.toISOString(),
      state,
    })
  }

  return { timeline, final: state, assigneesKnown }
}

function applyChange(
  state: ReplayedState,
  activity: ActivityRecord
): ReplayedState | null {
  switch (activity.type) {
    case ActivityType.TITLE_CHANGED: {
      const parsed = titleChanged.safeParse(activity.payload)
      return parsed.success ? { ...state, title: parsed.data.to } : null
    }
    case ActivityType.SEVERITY_CHANGED: {
      const parsed = severityChanged.safeParse(activity.payload)
      return parsed.success ? { ...state, severity: parsed.data.to } : null
    }
    case ActivityType.STATUS_CHANGED: {
      const parsed = statusChanged.safeParse(activity.payload)
      return parsed.success ? { ...state, status: parsed.data.to } : null
    }
    case ActivityType.ASSIGNED: {
      const parsed = assignment.safeParse(activity.payload)
      if (!parsed.success) return null
      return state.assigneeIds.includes(parsed.data.userId)
        ? state
        : { ...state, assigneeIds: [...state.assigneeIds, parsed.data.userId] }
    }
    case ActivityType.UNASSIGNED: {
      const parsed = assignment.safeParse(activity.payload)
      return parsed.success
        ? {
            ...state,
            assigneeIds: state.assigneeIds.filter(
              (id) => id !== parsed.data.userId
            ),
          }
        : null
    }
    case ActivityType.RESOLVED:
      return { ...state, status: IncidentStatus.RESOLVED }
    case ActivityType.INCIDENT_CREATED:
    case ActivityType.COMMENT_ADDED:
      return state
  }
}

export type CurrentState = ReplayedState

// The fields in which the replayed state and the stored incident disagree.
export function differences(
  replayed: Replay,
  current: CurrentState
): string[] | null {
  if (replayed.final === null) return null

  const differing: string[] = []
  if (replayed.final.title !== current.title) differing.push("title")
  if (replayed.final.severity !== current.severity) differing.push("severity")
  if (replayed.final.status !== current.status) differing.push("status")

  if (replayed.assigneesKnown) {
    const left = [...replayed.final.assigneeIds].sort()
    const right = [...current.assigneeIds].sort()
    if (left.length !== right.length || left.some((id, i) => id !== right[i])) {
      differing.push("assignees")
    }
  }
  return differing
}
