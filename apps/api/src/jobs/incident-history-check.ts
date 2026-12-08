import { pages, type MetricsSink } from "@workspace/chassis"
import type { PrismaClient } from "@workspace/db"
import type { Logger } from "pino"
import { differences, replay } from "../modules/incidents/incident.history.js"
import type { MaintenanceTask } from "./maintenance-tasks.js"

const HOUR_MS = 60 * 60 * 1000

// Replays the activity trail of recently changed incidents and compares the
// result with the stored row (see incident.history.ts). The two are written in
// the same transaction, so a difference is never lag: it means some code path
// changed an incident without recording an activity, or recorded one wrongly.
//
// Walks the incidents with an iterator over keyset pages, so a run uses the
// same memory and the same cost per page however many incidents there are.
export function incidentHistoryCheck(deps: {
  prisma: PrismaClient
  metrics: MetricsSink
  logger: Logger
  // Only incidents changed within this window are checked. Older ones were
  // judged by earlier runs and cannot have changed since.
  lookbackMs?: number
  pageSize?: number
  now?: () => Date
}): MaintenanceTask {
  const { prisma, metrics, logger } = deps
  const lookbackMs = deps.lookbackMs ?? 24 * HOUR_MS
  const pageSize = deps.pageSize ?? 200
  const now = deps.now ?? ((): Date => new Date())

  return {
    name: "incident-history-check",
    everyMs: 6 * HOUR_MS,
    run: async (): Promise<Record<string, number>> => {
      const since = new Date(now().getTime() - lookbackMs)
      let checked = 0
      let drifted = 0
      let unreplayable = 0
      const sample: { incidentId: string; fields: string[] }[] = []

      const incidentPages = pages(async (cursor?: string) => {
        const incidents = await prisma.incident.findMany({
          where: {
            updatedAt: { gte: since },
            ...(cursor !== undefined && { id: { gt: cursor } }),
          },
          orderBy: { id: "asc" },
          take: pageSize,
          select: {
            id: true,
            title: true,
            severity: true,
            status: true,
            assignees: { select: { userId: true } },
            activities: {
              select: {
                id: true,
                type: true,
                actorId: true,
                payload: true,
                createdAt: true,
              },
            },
          },
        })
        const last = incidents.at(-1)
        return {
          items: incidents,
          next: incidents.length < pageSize ? undefined : last?.id,
        }
      })

      for await (const batch of incidentPages) {
        for (const incident of batch) {
          checked++
          const differing = differences(replay(incident.activities), {
            title: incident.title,
            severity: incident.severity,
            status: incident.status,
            assigneeIds: incident.assignees.map(({ userId }) => userId),
          })

          if (differing === null) {
            // Created before activities carried enough to replay (or malformed).
            unreplayable++
          } else if (differing.length > 0) {
            drifted++
            if (sample.length < 10) {
              sample.push({ incidentId: incident.id, fields: differing })
            }
          }
        }
      }

      metrics.gauge("incident_history_drift", drifted)
      if (drifted > 0) {
        logger.warn(
          { sample },
          "incident state differs from its replayed activity history"
        )
      }
      return { checked, drifted, unreplayable }
    },
  }
}
