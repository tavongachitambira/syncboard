import { randomUUID } from "node:crypto"
import { Lifecycle } from "@workspace/chassis"
import express from "express"
import { buildRuntime } from "./bootstrap/runtime.js"
import { httpServerHook } from "./bootstrap/http-hook.js"
import { env } from "./env.js"
import { createOperationsRouter } from "./gateway/operations.router.js"
import { exceptionTracker } from "./lib/exception-tracker.js"
import { logger } from "./lib/logger.js"
import { metrics } from "./lib/metrics.js"

// A worker instance: the outbox relay, the event consumers and the job workers,
// with no API traffic. Run these when the API instances are started with
// RUN_WORKERS=false, so background work scales and fails independently of
// request handling. It still answers /health, /ready and /metrics on its own
// port, so it can be probed and scraped like the API.
async function start(): Promise<void> {
  const lifecycle = new Lifecycle({
    logger,
    tracker: exceptionTracker,
    shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
    drainDelayMs: env.DRAIN_DELAY_MS,
  })

  const runtime = buildRuntime({ instanceId: randomUUID(), role: "worker" })
  runtime.register(lifecycle)

  lifecycle.register(
    httpServerHook({
      name: "worker-http",
      port: env.WORKER_PORT,
      app: () => {
        const app = express()
        app.disable("x-powered-by")
        app.use(
          createOperationsRouter({
            readiness: runtime.readiness,
            isDraining: () => lifecycle.draining,
            metrics,
            metricsEnabled: env.PROMETHEUS_METRICS_ENABLED,
            internalToken: env.INTERNAL_TOKEN,
            production: env.NODE_ENV === "production",
            internal: runtime.internalRouter,
          })
        )
        return app
      },
      onListening: () =>
        logger.info({ port: env.WORKER_PORT }, "worker listening"),
    })
  )

  lifecycle.installProcessHandlers()

  logger.info(
    {
      service: `${env.SERVICE_NAME}-worker`,
      version: env.APP_VERSION,
      gitSha: env.GIT_SHA,
      node: process.version,
    },
    "starting"
  )
  metrics.gauge("build_info", 1, {
    version: env.APP_VERSION,
    git_sha: env.GIT_SHA ?? "unknown",
  })

  await lifecycle.start()
}

start().catch((error: unknown) => {
  logger.fatal({ error }, "Failed to start")
  process.exit(1)
})
