"use client"

import { z } from "zod"
import {
  IncidentStatus,
  Severity,
  type ActivityResponse,
} from "@workspace/shared"

import { Avatar, AvatarFallback, getInitials } from "@components/avatar"
import { SEVERITY_LABEL, STATUS_LABEL } from "@components/status"
import { formatDateTime } from "./format"

const titleChange = z.object({ from: z.string(), to: z.string() })
const statusChange = z.object({
  from: z.enum(IncidentStatus),
  to: z.enum(IncidentStatus),
})
const severityChange = z.object({
  from: z.enum(Severity),
  to: z.enum(Severity),
})
const assignment = z.object({
  userId: z.string(),
  // Older entries carry only the id.
  displayName: z.string().optional(),
})

// What happened, written to follow the person's name. An entry whose details
// cannot be read still says that something happened.
export function describeActivity({
  type,
  payload,
  actor,
}: ActivityResponse): string {
  switch (type) {
    case "INCIDENT_CREATED":
      return "opened the incident"
    case "TITLE_CHANGED": {
      const change = titleChange.safeParse(payload)
      return change.success
        ? `renamed it from “${change.data.from}” to “${change.data.to}”`
        : "renamed the incident"
    }
    case "STATUS_CHANGED": {
      const change = statusChange.safeParse(payload)
      return change.success
        ? `changed status from ${STATUS_LABEL[change.data.from]} to ${STATUS_LABEL[change.data.to]}`
        : "changed the status"
    }
    case "SEVERITY_CHANGED": {
      const change = severityChange.safeParse(payload)
      return change.success
        ? `changed severity from ${SEVERITY_LABEL[change.data.from]} to ${SEVERITY_LABEL[change.data.to]}`
        : "changed the severity"
    }
    case "ASSIGNED":
    case "UNASSIGNED": {
      const member = assignment.safeParse(payload)
      const name =
        member.success && member.data.userId === actor.id
          ? "themselves"
          : (member.success && member.data.displayName) || "a responder"
      return type === "ASSIGNED" ? `assigned ${name}` : `unassigned ${name}`
    }
    case "COMMENT_ADDED":
      return "added a comment"
    case "RESOLVED":
      return "resolved the incident"
    default:
      return "updated the incident"
  }
}

export function ActivityTimeline({
  activities,
}: {
  activities: readonly ActivityResponse[]
}) {
  if (activities.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">No activity recorded yet.</p>
    )
  }

  return (
    <ol className="flex flex-col gap-4">
      {activities.map((activity) => (
        <li key={activity.id} className="flex gap-2.5">
          <Avatar size="sm" aria-hidden="true">
            <AvatarFallback seed={activity.actor.id}>
              {getInitials(activity.actor.displayName)}
            </AvatarFallback>
          </Avatar>
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="text-sm break-words">
              <span className="font-medium">{activity.actor.displayName}</span>{" "}
              {describeActivity(activity)}
            </p>
            <time
              dateTime={activity.createdAt}
              className="text-xs text-muted-foreground"
            >
              {formatDateTime(activity.createdAt)}
            </time>
          </div>
        </li>
      ))}
    </ol>
  )
}
