import {
  IncidentStatus,
  Severity,
  type IncidentHistoryResponse,
  type IncidentResponse,
  type IncidentStatsResponse,
  type ListIncidentsInput,
  type PaginationMeta,
} from "@workspace/shared"
import { z } from "zod"
import { AppError } from "../../lib/errors.js"
import { database } from "../../lib/database.js"
import { prisma } from "../../lib/prisma.js"
import { StatDimension } from "../../visitors/stats.visitor.js"
import { differences, replay } from "./incident.history.js"
import { IncidentQueryBuilder } from "./incident.query-builder.js"
import {
  findIncident,
  incidentInclude,
  toIncidentResponse,
} from "./incident.repository.js"

// The read side. Writes go through the command bus; everything here only reads,
// and can therefore be served from a replica when staleness is tolerable.

// A list may trail a write by replication lag; a caller that needs to see its
// own write sends `X-Consistency: strong` and is served by the primary.
export async function listIncidents(
  organizationId: string,
  input: ListIncidentsInput
): Promise<{ data: IncidentResponse[]; pagination: PaginationMeta }> {
  const query = IncidentQueryBuilder.fromInput(organizationId, input).build()

  return database.read(organizationId, async (client) => {
    const [total, incidents] = await Promise.all([
      client.incident.count({ where: query.where }),
      client.incident.findMany({ ...query, include: incidentInclude }),
    ])

    return {
      data: incidents.map(toIncidentResponse),
      pagination: {
        page: input.page,
        limit: input.limit,
        total,
        pages: Math.ceil(total / input.limit),
      },
    }
  })
}

// The most recently updated incidents that are still open to change, for the
// dashboard.
export function listActiveIncidents(
  organizationId: string,
  limit: number
): Promise<IncidentResponse[]> {
  return database.read(organizationId, async (client) => {
    const incidents = await client.incident.findMany({
      where: { organizationId, status: { not: IncidentStatus.RESOLVED } },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: limit,
      include: incidentInclude,
    })
    return incidents.map(toIncidentResponse)
  })
}

// Single reads use the primary: the version a client sends back with its next
// edit must be the current one, not a replica's older copy.
export async function getIncident(
  organizationId: string,
  incidentId: string
): Promise<IncidentResponse> {
  const incident = await findIncident(prisma, organizationId, incidentId)
  if (incident === null) {
    throw new AppError("INCIDENT_NOT_FOUND", "Incident not found", 404)
  }
  return toIncidentResponse(incident)
}

export async function getIncidentHistory(
  organizationId: string,
  incidentId: string
): Promise<IncidentHistoryResponse> {
  const incident = await findIncident(prisma, organizationId, incidentId)
  if (incident === null) {
    throw new AppError("INCIDENT_NOT_FOUND", "Incident not found", 404)
  }

  const activities = await prisma.activity.findMany({
    where: { incidentId },
    select: {
      id: true,
      type: true,
      actorId: true,
      payload: true,
      createdAt: true,
    },
  })

  const replayed = replay(activities)
  const differing = differences(replayed, {
    title: incident.title,
    severity: incident.severity,
    status: incident.status,
    assigneeIds: incident.assignees.map((assignment) => assignment.userId),
  })

  return {
    timeline: replayed.timeline,
    consistent: differing === null ? null : differing.length === 0,
    differences: differing ?? [],
  }
}

const statusSchema = z.enum(IncidentStatus)
const severitySchema = z.enum(Severity)

// Dashboard counters from the read model (IncidentStat). A counter can read
// slightly below its true value mid-flight when events apply out of order, so
// negatives are shown as zero.
export async function getIncidentStats(
  organizationId: string
): Promise<IncidentStatsResponse> {
  const rows = await database.read(organizationId, (client) =>
    client.incidentStat.findMany({ where: { organizationId } })
  )

  const byStatus: Record<IncidentStatus, number> = {
    OPEN: 0,
    INVESTIGATING: 0,
    MITIGATING: 0,
    RESOLVED: 0,
  }
  const activeBySeverity: Record<Severity, number> = {
    CRITICAL: 0,
    HIGH: 0,
    MEDIUM: 0,
    LOW: 0,
  }

  for (const { dimension, key, count } of rows) {
    const value = Math.max(0, count)
    if (dimension === StatDimension.STATUS) {
      const status = statusSchema.safeParse(key)
      if (status.success) byStatus[status.data] = value
    } else if (dimension === StatDimension.ACTIVE_SEVERITY) {
      const severity = severitySchema.safeParse(key)
      if (severity.success) activeBySeverity[severity.data] = value
    }
  }

  const total =
    byStatus.OPEN +
    byStatus.INVESTIGATING +
    byStatus.MITIGATING +
    byStatus.RESOLVED
  return {
    total,
    active: total - byStatus.RESOLVED,
    byStatus,
    activeBySeverity,
  }
}
