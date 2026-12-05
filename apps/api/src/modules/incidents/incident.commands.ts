import type { CommandHandlers } from "@workspace/chassis"
import type {
  CreateIncidentInput,
  IncidentResponse,
  UpdateIncidentInput,
} from "@workspace/shared"
import { AppError, BusinessError, ConflictError } from "../../lib/errors.js"
import { unitOfWork } from "../../lib/events.js"
import { isUniqueViolation } from "../../lib/prisma-errors.js"
import { prisma } from "../../lib/prisma.js"
import { ErrorCode } from "@workspace/shared"
import type { Prisma } from "@workspace/db"
import { IncidentAggregate } from "./incident.aggregate.js"
import {
  findIncident,
  incidentInclude,
  toIncidentResponse,
  toMemento,
} from "./incident.repository.js"

// The commands the incident domain accepts. Callers never import the handlers;
// they send one of these to the bus (see incident.bus.ts).
export type IncidentCommands = {
  createIncident: {
    input: {
      organizationId: string
      actorId: string
      data: CreateIncidentInput
    }
    result: IncidentResponse
  }
  updateIncident: {
    input: {
      organizationId: string
      incidentId: string
      actorId: string
      data: UpdateIncidentInput
    }
    result: IncidentResponse
  }
  resolveIncident: {
    input: { organizationId: string; incidentId: string; actorId: string }
    result: IncidentResponse
  }
  assignMember: {
    input: {
      organizationId: string
      incidentId: string
      actorId: string
      memberId: string
    }
    result: IncidentResponse
  }
  unassignMember: {
    input: {
      organizationId: string
      incidentId: string
      actorId: string
      memberId: string
    }
    result: IncidentResponse
  }
}

const VERSION_CONFLICT_MESSAGE =
  "Incident was modified by another user. Please refresh and try again."

function incidentNotFound(): AppError {
  return new AppError("INCIDENT_NOT_FOUND", "Incident not found", 404)
}

// A conditional write matched nothing. Look at the row again (inside the same
// transaction) to report why: it is gone, already resolved, or changed under us.
async function explainFailedWrite(
  tx: Prisma.TransactionClient,
  organizationId: string,
  incidentId: string,
  resolvedMessage: string
): Promise<AppError> {
  const current = await tx.incident.findFirst({
    where: { id: incidentId, organizationId },
    select: { status: true },
  })
  if (current === null) return incidentNotFound()
  if (current.status === "RESOLVED") {
    return new BusinessError(
      ErrorCode.INCIDENT_ALREADY_RESOLVED,
      resolvedMessage
    )
  }
  return new ConflictError(VERSION_CONFLICT_MESSAGE)
}

export const incidentHandlers: CommandHandlers<IncidentCommands> = {
  async createIncident({ organizationId, actorId, data }) {
    const service = await prisma.service.findFirst({
      where: { id: data.serviceId, organizationId },
      select: { ownerId: true },
    })
    if (service === null) {
      throw new AppError("SERVICE_NOT_FOUND", "Service not found", 404)
    }

    if (data.assignees.length > 0) {
      const members = await prisma.user.findMany({
        where: { id: { in: data.assignees }, organizationId },
        select: { id: true },
      })
      if (members.length !== data.assignees.length) {
        throw new AppError(
          "INVALID_ASSIGNEE",
          "One or more assignees are not members of this organization",
          400
        )
      }
    }

    return unitOfWork.run(async ({ tx, emit, recordActivity }) => {
      const created = await tx.incident.create({
        data: {
          organizationId,
          serviceId: data.serviceId,
          title: data.title,
          severity: data.severity,
          assignees: {
            create: data.assignees.map((userId) => ({ userId })),
          },
        },
        include: incidentInclude,
      })

      await recordActivity({
        organizationId,
        incidentId: created.id,
        actorId,
        type: "INCIDENT_CREATED",
        payload: {
          title: created.title,
          severity: created.severity,
          serviceId: created.serviceId,
          assigneeIds: data.assignees,
        },
      })

      const incident = toIncidentResponse(created)
      emit({
        type: "incident.created",
        organizationId,
        aggregateType: "incident",
        aggregateId: created.id,
        actorId,
        payload: { incident, serviceOwnerId: service.ownerId },
      })
      return incident
    })
  },

  async updateIncident({ organizationId, incidentId, actorId, data }) {
    const row = await findIncident(prisma, organizationId, incidentId)
    if (row === null) throw incidentNotFound()

    const { version, ...fields } = data
    const aggregate = IncidentAggregate.restore(toMemento(row))

    // Rules first (a resolved incident refuses), then the early exit for a
    // stale client copy.
    const changes = aggregate.edit(fields)
    if (version !== row.version) {
      throw new ConflictError(VERSION_CONFLICT_MESSAGE)
    }

    return unitOfWork.run(async ({ tx, emit, recordActivity }) => {
      // The checks above are only early exits. Two requests holding the same
      // version can both pass them, so the write itself is the compare-and-set:
      // matching on `version` (and "not resolved") means the second UPDATE finds
      // nothing once the first has committed, instead of overwriting it.
      const { count } = await tx.incident.updateMany({
        where: {
          id: incidentId,
          organizationId,
          version: row.version,
          status: { not: "RESOLVED" },
        },
        data: {
          ...(fields.title !== undefined && { title: fields.title }),
          ...(fields.severity !== undefined && { severity: fields.severity }),
          ...(fields.status !== undefined && { status: fields.status }),
          version: { increment: 1 },
        },
      })
      if (count === 0) {
        throw await explainFailedWrite(
          tx,
          organizationId,
          incidentId,
          "A resolved incident cannot be modified."
        )
      }

      for (const change of changes) {
        await recordActivity({
          organizationId,
          incidentId,
          actorId,
          type:
            change.kind === "title"
              ? "TITLE_CHANGED"
              : change.kind === "severity"
                ? "SEVERITY_CHANGED"
                : "STATUS_CHANGED",
          payload: { from: change.from, to: change.to },
        })
      }

      const updated = await tx.incident.findUniqueOrThrow({
        where: { id: incidentId },
        include: incidentInclude,
      })
      const incident = toIncidentResponse(updated)
      const base = {
        organizationId,
        aggregateType: "incident",
        aggregateId: incidentId,
        actorId,
      } as const

      // Always announced, even when nothing differed: the version moved, and
      // clients holding the old one must learn the new one or their next edit
      // would be rejected as stale.
      emit({
        ...base,
        type: "incident.updated",
        payload: { incident, changes: changes.map((change) => change.kind) },
      })
      for (const change of changes) {
        if (change.kind === "status") {
          emit({
            ...base,
            type: "incident.status.changed",
            payload: {
              incidentId,
              from: change.from,
              to: change.to,
              version: updated.version,
            },
          })
        } else if (change.kind === "severity") {
          emit({
            ...base,
            type: "incident.severity.changed",
            payload: {
              incidentId,
              from: change.from,
              to: change.to,
              version: updated.version,
            },
          })
        }
      }
      return incident
    })
  },

  resolveIncident({ organizationId, incidentId, actorId }) {
    return unitOfWork.run(async ({ tx, emit, recordActivity }) => {
      const row = await findIncident(tx, organizationId, incidentId)
      if (row === null) throw incidentNotFound()

      const aggregate = IncidentAggregate.restore(toMemento(row))
      const resolvedAt = new Date()
      const change = aggregate.resolve(resolvedAt)

      // Conditional write, so two concurrent requests cannot both succeed (that
      // recorded two RESOLVED activities and overwrote resolvedAt); the loser
      // matches no row and is reported as already resolved.
      const { count } = await tx.incident.updateMany({
        where: { id: incidentId, organizationId, status: { not: "RESOLVED" } },
        data: {
          status: "RESOLVED",
          resolvedAt,
          version: { increment: 1 },
        },
      })
      if (count === 0) {
        throw await explainFailedWrite(
          tx,
          organizationId,
          incidentId,
          "Incident is already resolved."
        )
      }

      const resolved = await tx.incident.findUniqueOrThrow({
        where: { id: incidentId },
        include: incidentInclude,
      })
      await recordActivity({
        organizationId,
        incidentId,
        actorId,
        type: "RESOLVED",
        payload: { resolvedAt: resolved.resolvedAt?.toISOString() },
      })

      const incident = toIncidentResponse(resolved)
      const base = {
        organizationId,
        aggregateType: "incident",
        aggregateId: incidentId,
        actorId,
      } as const
      emit({
        ...base,
        type: "incident.status.changed",
        payload: {
          incidentId,
          from: change.from,
          to: change.to,
          version: resolved.version,
        },
      })
      emit({
        ...base,
        type: "incident.resolved",
        payload: { incident, from: change.from },
      })
      return incident
    })
  },

  async assignMember({ organizationId, incidentId, actorId, memberId }) {
    const [row, member] = await Promise.all([
      findIncident(prisma, organizationId, incidentId),
      prisma.user.findFirst({ where: { id: memberId, organizationId } }),
    ])
    if (row === null) throw incidentNotFound()
    if (member === null) {
      throw new AppError(
        "MEMBER_NOT_FOUND",
        "Member not found in this organization",
        404
      )
    }
    IncidentAggregate.restore(toMemento(row)).assertEditable()

    try {
      return await unitOfWork.run(async ({ tx, emit, recordActivity }) => {
        await tx.incidentAssignee.create({
          data: { incidentId, userId: memberId },
        })
        await recordActivity({
          organizationId,
          incidentId,
          actorId,
          type: "ASSIGNED",
          payload: { userId: memberId, displayName: member.displayName },
        })
        emit({
          type: "incident.assignment.created",
          organizationId,
          aggregateType: "incident",
          aggregateId: incidentId,
          actorId,
          payload: {
            incidentId,
            incidentTitle: row.title,
            severity: row.severity,
            assignee: {
              id: member.id,
              displayName: member.displayName,
              avatarUrl: member.avatarUrl,
            },
          },
        })
        return toIncidentResponse(
          await tx.incident.findUniqueOrThrow({
            where: { id: incidentId },
            include: incidentInclude,
          })
        )
      })
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError(
          "ALREADY_ASSIGNED",
          "User is already assigned to this incident",
          409
        )
      }
      throw error
    }
  },

  async unassignMember({ organizationId, incidentId, actorId, memberId }) {
    const row = await findIncident(prisma, organizationId, incidentId)
    if (row === null) throw incidentNotFound()
    IncidentAggregate.restore(toMemento(row)).assertEditable()

    const assignment = row.assignees.find((a) => a.userId === memberId)
    if (assignment === undefined) {
      throw new AppError("ASSIGNMENT_NOT_FOUND", "Assignment not found", 404)
    }

    return unitOfWork.run(async ({ tx, emit, recordActivity }) => {
      await tx.incidentAssignee.delete({
        where: { incidentId_userId: { incidentId, userId: memberId } },
      })
      await recordActivity({
        organizationId,
        incidentId,
        actorId,
        type: "UNASSIGNED",
        payload: {
          userId: memberId,
          displayName: assignment.user.displayName,
        },
      })
      emit({
        type: "incident.assignment.removed",
        organizationId,
        aggregateType: "incident",
        aggregateId: incidentId,
        actorId,
        payload: {
          incidentId,
          assignee: {
            id: assignment.user.id,
            displayName: assignment.user.displayName,
            avatarUrl: assignment.user.avatarUrl,
          },
        },
      })
      return toIncidentResponse(
        await tx.incident.findUniqueOrThrow({
          where: { id: incidentId },
          include: incidentInclude,
        })
      )
    })
  },
}
