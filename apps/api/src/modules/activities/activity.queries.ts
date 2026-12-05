import type { ActivityResponse } from "@workspace/shared"
import { z } from "zod"
import { database } from "../../lib/database.js"
import { AppError } from "../../lib/errors.js"

// Activity writers only ever store objects; anything else reads as empty.
const payloadSchema = z.record(z.string(), z.unknown())

// An incident's timeline, oldest first. Read side only: activities are written
// by the commands that change the incident (see UnitOfWork.recordActivity), and
// may trail a write by replication lag unless the caller asks for
// `X-Consistency: strong`.
export function listActivities(
  organizationId: string,
  incidentId: string
): Promise<ActivityResponse[]> {
  return database.read(organizationId, async (client) => {
    const incident = await client.incident.findFirst({
      where: { id: incidentId, organizationId },
      select: { id: true },
    })
    if (incident === null) {
      throw new AppError("INCIDENT_NOT_FOUND", "Incident not found", 404)
    }

    const activities = await client.activity.findMany({
      where: { incidentId },
      include: {
        actor: { select: { id: true, displayName: true, avatarUrl: true } },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    })

    return activities.map((a) => {
      const payload = payloadSchema.safeParse(a.payload)
      return {
        id: a.id,
        incidentId: a.incidentId,
        actor: {
          id: a.actor.id,
          displayName: a.actor.displayName,
          avatarUrl: a.actor.avatarUrl,
        },
        type: a.type,
        payload: payload.success ? payload.data : {},
        createdAt: a.createdAt.toISOString(),
      }
    })
  })
}
