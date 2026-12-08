import type { Prisma } from "@workspace/db"
import type { IncidentResponse } from "@workspace/shared"
import type { IncidentMemento } from "./incident.aggregate.js"

export const incidentInclude = {
  assignees: {
    include: { user: true },
    orderBy: { assignedAt: "asc" },
  },
} satisfies Prisma.IncidentInclude

export type IncidentRow = Prisma.IncidentGetPayload<{
  include: typeof incidentInclude
}>

// Anything that can run an incident query: the client, a replica, or a
// transaction.
export type IncidentReader = {
  incident: Pick<Prisma.TransactionClient["incident"], "findFirst">
}

export function toIncidentResponse(row: IncidentRow): IncidentResponse {
  return {
    id: row.id,
    organizationId: row.organizationId,
    serviceId: row.serviceId,
    title: row.title,
    severity: row.severity,
    status: row.status,
    version: row.version,
    assignees: row.assignees.map((assignment) => ({
      id: assignment.user.id,
      displayName: assignment.user.displayName,
      avatarUrl: assignment.user.avatarUrl,
    })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
  }
}

export function toMemento(row: IncidentRow): IncidentMemento {
  return {
    id: row.id,
    organizationId: row.organizationId,
    serviceId: row.serviceId,
    title: row.title,
    severity: row.severity,
    status: row.status,
    version: row.version,
    assigneeIds: row.assignees.map((assignment) => assignment.userId),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    resolvedAt: row.resolvedAt,
  }
}

// Scoped to the organization: an id from another tenant is simply not found.
export function findIncident(
  reader: IncidentReader,
  organizationId: string,
  incidentId: string
): Promise<IncidentRow | null> {
  return reader.incident.findFirst({
    where: { id: incidentId, organizationId },
    include: incidentInclude,
  })
}
