"use client"

import Link from "next/link"
import type { AssigneeResponse, IncidentResponse } from "@workspace/shared"

import { Avatar, AvatarFallback, getInitials } from "@components/avatar"
import { Skeleton } from "@components/skeleton"
import { SeverityBadge, StatusBadge } from "@components/status"
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@components/table"
import { useNow } from "@/hooks/use-now"
import { formatAgo, formatDateTime } from "./format"

export function incidentHref(incidentId: string): string {
  return `/dashboard/incidents/${incidentId}`
}

export function Assignees({
  assignees,
}: {
  assignees: readonly AssigneeResponse[]
}) {
  if (assignees.length === 0) {
    return <span className="text-muted-foreground">Unassigned</span>
  }
  const names = assignees.map((assignee) => assignee.displayName).join(", ")
  const more = assignees.length - 3

  return (
    <span className="inline-flex items-center gap-1" title={names}>
      <span aria-hidden="true" className="flex -space-x-1">
        {assignees.slice(0, 3).map((assignee) => (
          <Avatar key={assignee.id} size="xs" className="ring-2 ring-card">
            <AvatarFallback seed={assignee.id}>
              {getInitials(assignee.displayName)}
            </AvatarFallback>
          </Avatar>
        ))}
      </span>
      {more > 0 ? (
        <span aria-hidden="true" className="text-xs text-muted-foreground">
          +{more}
        </span>
      ) : null}
      <span className="sr-only">{names}</span>
    </span>
  )
}

// Narrower than this, a row shows its details on a second line under the title.
const WIDE_ONLY = "max-lg:hidden"

const SKELETON_WIDTHS = ["w-3/4", "w-1/2", "w-5/6", "w-2/5", "w-3/5"]

export function IncidentTable({
  caption,
  incidents,
  serviceNames,
}: {
  caption: string
  // Undefined while loading: skeleton rows hold the space.
  incidents: readonly IncidentResponse[] | undefined
  serviceNames: ReadonlyMap<string, string> | undefined
}) {
  const now = useNow()

  return (
    <Table containerClassName="rounded-card border border-border">
      <TableCaption>{caption}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead className="w-full">Incident</TableHead>
          <TableHead className={WIDE_ONLY}>Severity</TableHead>
          <TableHead className={WIDE_ONLY}>Status</TableHead>
          <TableHead className={WIDE_ONLY}>Service</TableHead>
          <TableHead className={WIDE_ONLY}>Assignees</TableHead>
          <TableHead className={WIDE_ONLY}>Updated</TableHead>
        </TableRow>
      </TableHeader>
      {incidents === undefined ? (
        <TableBody aria-busy="true">
          {SKELETON_WIDTHS.map((width, row) => (
            <TableRow key={width}>
              <TableCell className="w-full max-w-0">
                {row === 0 ? (
                  <span className="sr-only" role="status">
                    Loading incidents
                  </span>
                ) : null}
                <Skeleton className={`h-3 ${width}`} />
              </TableCell>
              {[0, 1, 2, 3, 4].map((column) => (
                <TableCell key={column} className={WIDE_ONLY}>
                  <Skeleton className="h-3 w-16" />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      ) : (
        <TableBody>
          {incidents.map((incident) => {
            const service = serviceNames?.get(incident.serviceId) ?? "—"
            const updated = (
              <time
                dateTime={incident.updatedAt}
                title={formatDateTime(incident.updatedAt)}
              >
                {formatAgo(incident.updatedAt, now)}
              </time>
            )

            return (
              <TableRow key={incident.id}>
                <TableCell className="w-full max-w-0 py-1.5">
                  {/* The ::after stretches the link over the whole cell. */}
                  <Link
                    href={incidentHref(incident.id)}
                    className="block truncate rounded-sm font-medium focus-ring after:absolute after:inset-0 ready:hover:underline"
                  >
                    {incident.title}
                  </Link>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs text-muted-foreground lg:hidden">
                    <SeverityBadge severity={incident.severity} />
                    <StatusBadge status={incident.status} />
                    <span>{service}</span>
                    <Assignees assignees={incident.assignees} />
                    <span>Updated {updated}</span>
                  </div>
                </TableCell>
                <TableCell className={WIDE_ONLY}>
                  <SeverityBadge severity={incident.severity} />
                </TableCell>
                <TableCell className={WIDE_ONLY}>
                  <StatusBadge status={incident.status} />
                </TableCell>
                <TableCell className={WIDE_ONLY}>{service}</TableCell>
                <TableCell className={WIDE_ONLY}>
                  <Assignees assignees={incident.assignees} />
                </TableCell>
                <TableCell className={`${WIDE_ONLY} text-muted-foreground`}>
                  {updated}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      )}
    </Table>
  )
}
