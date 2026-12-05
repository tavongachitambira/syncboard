import { randomUUID } from "node:crypto"
import { createAdapter } from "@socket.io/redis-adapter"
import {
  CompositeHealthCheck,
  Lifecycle,
  ProbeCheck,
  RedisServiceRegistry,
  RedisStreamsBroker,
} from "@workspace/chassis"
import { Redis } from "ioredis"
import { EventBridge } from "./bridge/event-bridge.js"
import { SocketIoGateway } from "./bridge/gateway.js"
import { env } from "./env.js"
import { createHttpHandler } from "./http/handler.js"
import { exceptionTracker } from "./lib/exception-tracker.js"
import { logger } from "./lib/logger.js"
import { metrics } from "./lib/metrics.js"
import { createSocketServer } from "./socket-server.js"

const instanceId = randomUUID()

// Commands (health, registry, the event stream). Failing fast would turn a
// short Redis blip into dropped pushes, so commands wait for the reconnect.
const redis = new Redis(env.REDIS_URL, {
  lazyConnect: true,
  maxRetriesPerRequest: 3,
})
// The Redis adapter needs a publisher and a separate subscriber connection.
const pubClient = redis.duplicate()
const subClient = redis.duplicate()
for (const client of [redis, pubClient, subClient]) {
  client.on("error", (error: Error) => logger.error({ error }, "Redis error"))
}

const lifecycle = new Lifecycle({
  logger,
  tracker: exceptionTracker,
  shutdownTimeoutMs: 10_000,
})

const broker = new RedisStreamsBroker(redis)

// Created in the server hook below, after Redis is up; read by readiness and
// the bridge.
let bridge: EventBridge | undefined

const readiness = new CompositeHealthCheck("syncboard-socket", [
  new ProbeCheck("redis", async () => {
    await redis.ping()
  }),
  // Without the bridge connections still work but nothing is pushed, so the
  // instance is degraded, not down.
  new ProbeCheck(
    "event-bridge",
    () =>
      env.EVENT_BRIDGE_ENABLED && bridge?.running !== true
        ? Promise.reject(new Error("event bridge is not running"))
        : Promise.resolve(),
    { critical: false }
  ),
])

const registry = new RedisServiceRegistry(redis, {
  onError: (error) => logger.warn({ error }, "service registry heartbeat"),
})

const { httpServer, io } = createSocketServer({
  webUrl: env.WEB_URL,
  publicKey: env.JWT_PUBLIC_KEY,
  logger,
  metrics,
  httpHandler: createHttpHandler({
    readiness,
    isDraining: () => lifecycle.draining,
    metrics,
    metricsEnabled: env.PROMETHEUS_METRICS_ENABLED,
    internalToken: env.INTERNAL_TOKEN,
    production: env.NODE_ENV === "production",
  }),
})

// Composition root. Started in this order and stopped in reverse: connections
// to Redis first, the Socket.IO server with its adapter, the event bridge once
// there is something to push to, and the HTTP listener last so nothing is
// accepted before the rest can serve it.
lifecycle
  .register({
    name: "redis",
    start: async () => {
      await Promise.all([
        redis.connect(),
        pubClient.connect(),
        subClient.connect(),
      ])
    },
    stop: async () => {
      await Promise.allSettled([
        redis.quit(),
        pubClient.quit(),
        subClient.quit(),
      ])
    },
  })
  .register({
    name: "socket.io",
    start: () => {
      io.adapter(createAdapter(pubClient, subClient))
    },
    // Closes every connection and the HTTP server underneath.
    stop: () => new Promise<void>((resolve) => void io.close(() => resolve())),
  })
  .register({
    name: "event-bridge",
    start: async () => {
      if (!env.EVENT_BRIDGE_ENABLED) return
      bridge = new EventBridge({
        broker,
        gateway: new SocketIoGateway(io),
        metrics,
        logger,
        instanceId,
      })
      await bridge.start()
    },
    stop: () => bridge?.stop(),
  })
  .register({
    name: "http",
    start: () =>
      new Promise<void>((resolve, reject) => {
        httpServer.once("error", reject)
        httpServer.listen(env.PORT, () => {
          logger.info(
            { port: env.PORT, env: env.NODE_ENV, version: env.APP_VERSION },
            "socket listening"
          )
          resolve()
        })
      }),
  })
  .register({
    // Self-registration: announce this instance and keep renewing; a crash just
    // lets the entry expire.
    name: "service-registry",
    start: () =>
      registry.register({
        name: env.SERVICE_NAME,
        instanceId,
        version: env.APP_VERSION,
        startedAt: new Date().toISOString(),
        ...(env.SERVICE_URL !== undefined && { url: env.SERVICE_URL }),
      }),
    stop: () => registry.deregister(),
  })

lifecycle.installProcessHandlers()

metrics.gauge("build_info", 1, { version: env.APP_VERSION })

lifecycle.start().catch((error: unknown) => {
  logger.fatal({ error }, "Failed to start")
  process.exit(1)
})
