import { randomUUID } from "node:crypto"
import { Lifecycle } from "@workspace/chassis"
import { createApp } from "./app.js"
import { httpServerHook } from "./bootstrap/http-hook.js"
import { buildRuntime } from "./bootstrap/runtime.js"
import { env } from "./env.js"
import { exceptionTracker } from "./lib/exception-tracker.js"
import { logger } from "./lib/logger.js"
import { metrics } from "./lib/metrics.js"

// Composition root. The chassis Lifecycle starts the parts in the order they
// are registered (database, Redis, warm-up, background workers, then HTTP last
// so nothing is served before it can work) and stops them in reverse on
// SIGTERM/SIGINT: stop accepting requests, let in-flight ones finish, then stop
// the workers, then close Redis and the database. If shutdown takes longer than
// SHUTDOWN_TIMEOUT_MS the process exits with code 1.
async function start(): Promise<void> {
  const lifecycle = new Lifecycle({
    logger,
    tracker: exceptionTracker,
    shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
    drainDelayMs: env.DRAIN_DELAY_MS,
  })

  const runtime = buildRuntime({ instanceId: randomUUID(), role: "web" })
  runtime.register(lifecycle)

  lifecycle.register(
    httpServerHook({
      name: "http",
      port: env.PORT,
      app: () =>
        createApp({
          readiness: runtime.readiness,
          isDraining: () => lifecycle.draining,
          internal: runtime.internalRouter,
          eventLoopLagMs: runtime.eventLoopLagMs,
        }),
      onListening: () =>
        logger.info(
          {
            port: env.PORT,
            environment: env.NODE_ENV,
            version: env.APP_VERSION,
            gitSha: env.GIT_SHA,
            workers: env.RUN_WORKERS,
          },
          "api listening"
        ),
    })
  )

  lifecycle.installProcessHandlers()

  logger.info(
    {
      service: env.SERVICE_NAME,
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
