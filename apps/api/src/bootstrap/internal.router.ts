import { Router, type Request, type Router as ExpressRouter } from "express"
import type { MessageBroker, ServiceRegistry } from "@workspace/chassis"
import type { PrismaClient } from "@workspace/db"
import { EVENT_STREAM } from "@workspace/shared"
import type { JobRunner } from "../jobs/job-runner.js"
import { NotFoundError } from "../lib/errors.js"

export type InternalDependencies = {
  prisma: PrismaClient
  broker: MessageBroker
  registry: ServiceRegistry
  // Instances of these services are listed by /internal/instances.
  serviceNames: readonly string[]
  // The job runner exists only in processes that run workers.
  jobs: () => JobRunner | undefined
}

function param(req: Request, name: string): string {
  const value = req.params[name]
  return typeof value === "string" ? value : ""
}

// Operator endpoints, mounted under /internal behind the internal token (see
// gateway/operations.router.ts). They answer the questions asked when the
// event pipeline misbehaves, and offer the fixes that need no deploy.
export function createInternalRouter(
  deps: InternalDependencies
): ExpressRouter {
  const router = Router()

  // Where events stand: waiting in the outbox, parked, or behind in a consumer.
  router.get("/outbox", async (_req, res) => {
    const [pending, parked, oldest, backlog] = await Promise.all([
      deps.prisma.outboxEvent.count({
        where: { publishedAt: null, deadAt: null },
      }),
      deps.prisma.outboxEvent.count({ where: { deadAt: { not: null } } }),
      deps.prisma.outboxEvent.aggregate({
        _min: { occurredAt: true },
        where: { publishedAt: null, deadAt: null },
      }),
      deps.broker.backlog(EVENT_STREAM),
    ])
    res.json({
      success: true,
      data: {
        pending,
        parked,
        oldestPendingSince: oldest._min.occurredAt?.toISOString() ?? null,
        consumerBacklog: backlog,
      },
    })
  })

  // Puts a parked event back in line, once whatever was wrong with it is fixed.
  router.post("/outbox/:eventId/retry", async (req, res) => {
    const released = await deps.prisma.outboxEvent.updateMany({
      where: { id: param(req, "eventId"), deadAt: { not: null } },
      data: {
        deadAt: null,
        attempts: 0,
        nextAttemptAt: null,
        lastError: null,
      },
    })
    if (released.count === 0) throw new NotFoundError("Parked event")
    res.json({ success: true, data: {} })
  })

  // Service discovery: the live instances announced by the registry.
  router.get("/instances", async (_req, res) => {
    const instances = (
      await Promise.all(
        deps.serviceNames.map((name) => deps.registry.discover(name))
      )
    ).flat()
    res.json({ success: true, data: instances })
  })

  // Runs a maintenance task now, in addition to its schedule.
  router.post("/jobs/:name", async (req, res) => {
    const runner = deps.jobs()
    if (runner === undefined || !(await runner.trigger(param(req, "name")))) {
      throw new NotFoundError("Job")
    }
    res.status(202).json({ success: true, data: {} })
  })

  return router
}
