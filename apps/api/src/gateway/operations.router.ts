import { Router, type Router as ExpressRouter } from "express"
import {
  isReady,
  type HealthCheck,
  type PrometheusMetrics,
} from "@workspace/chassis"
import { NotFoundError } from "../lib/errors.js"
import {
  internalGuard,
  presentedToken,
  tokenMatches,
} from "./internal-guard.js"

export type OperationsOptions = {
  // The readiness tree: database, Redis, event pipeline, replicas, cache.
  readiness: HealthCheck
  // True once shutdown has begun, so /ready tells the load balancer to stop.
  isDraining: () => boolean
  metrics: PrometheusMetrics
  metricsEnabled: boolean
  internalToken: string | undefined
  production: boolean
  // Extra routes under /internal (outbox status, job triggers...).
  internal?: ExpressRouter
}

// Everything an operator or an orchestrator asks of the service, kept apart
// from the API: mounted before rate limiting, back pressure and body parsing,
// so a probe is answered even when the API is shedding load.
export function createOperationsRouter(
  options: OperationsOptions
): ExpressRouter {
  const router = Router()
  const guard = internalGuard({
    token: options.internalToken,
    production: options.production,
  })

  // Liveness: the process is up and the event loop answers. It checks no
  // dependency on purpose, so a database outage does not get every instance
  // restarted.
  router.get("/health", (_req, res) => {
    res.setHeader("Cache-Control", "no-store")
    res.json({ status: "healthy" })
  })

  // Readiness: should this instance receive traffic? 503 while draining or
  // when a critical dependency is down; degraded (a cache or replica is down)
  // still takes traffic. The per-dependency detail, which can name hosts, is
  // only returned to a caller holding the internal token.
  router.get("/ready", async (req, res) => {
    res.setHeader("Cache-Control", "no-store")

    if (options.isDraining()) {
      res.status(503).json({ status: "draining" })
      return
    }

    const result = await options.readiness.check()
    const ready = isReady(result)
    const privileged =
      options.internalToken !== undefined
        ? tokenMatches(presentedToken(req), options.internalToken)
        : !options.production

    res
      .status(ready ? 200 : 503)
      .json(privileged ? result : { status: result.status })
  })

  router.get("/metrics", guard, async (_req, res) => {
    if (!options.metricsEnabled) throw new NotFoundError("Route")
    res.setHeader("Content-Type", options.metrics.contentType)
    res.setHeader("Cache-Control", "no-store")
    res.send(await options.metrics.render())
  })

  if (options.internal !== undefined) {
    router.use("/internal", guard, options.internal)
  }

  return router
}
