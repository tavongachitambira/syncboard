import cookieParser from "cookie-parser"
import cors from "cors"
import express, { type Express, type Router as ExpressRouter } from "express"
import {
  Bulkhead,
  type HealthCheck,
  type RateLimitStrategy,
} from "@workspace/chassis"
import { env } from "./env.js"
import { backPressure } from "./gateway/back-pressure.js"
import { callerRateLimit } from "./gateway/caller-rate-limit.js"
import { reenterContext } from "./gateway/context.js"
import { edgeLinks } from "./gateway/index.js"
import { createOperationsRouter } from "./gateway/operations.router.js"
import { noStore } from "./gateway/security-headers.js"
import { infrastructure } from "./lib/infrastructure.js"
import { logger } from "./lib/logger.js"
import { metrics } from "./lib/metrics.js"
import { verifyAccessToken } from "./lib/tokens.js"
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js"
import { originCheck } from "./middleware/origin-check.js"
import { activitiesRouter } from "./modules/activities/activities.router.js"
import { authRouter } from "./modules/auth/auth.router.js"
import { bffRouter } from "./modules/bff/bff.router.js"
import { commentsRouter } from "./modules/comments/comments.router.js"
import { incidentsRouter } from "./modules/incidents/incidents.router.js"
import { membersRouter } from "./modules/members/members.router.js"
import { notificationsRouter } from "./modules/notifications/notifications.router.js"
import { organizationsRouter } from "./modules/organizations/organizations.router.js"
import { servicesRouter } from "./modules/services/services.router.js"

export type AppDependencies = {
  // What /ready reports on.
  readiness: HealthCheck
  isDraining?: () => boolean
  // Routes mounted under /internal (outbox status, job triggers).
  internal?: ExpressRouter
  // Replaceable for tests; the defaults come from the infrastructure factory
  // and the environment.
  userLimiter?: RateLimitStrategy
  anonymousLimiter?: RateLimitStrategy
  bulkhead?: Bulkhead
  // How far behind the event loop is, in ms; requests are shed while it
  // exceeds EVENT_LOOP_LAG_SHED_MS. Left out, the check is off.
  eventLoopLagMs?: () => number
}

async function userIdOf(token: string): Promise<string | undefined> {
  try {
    // An expired token still names its owner, which is all the limiter needs.
    return (await verifyAccessToken(token, { allowExpired: true })).sub
  } catch {
    return undefined
  }
}

export function createApp(deps: AppDependencies): Express {
  const app = express()

  app.disable("x-powered-by")
  app.set("trust proxy", env.TRUST_PROXY)

  // 1. Every request: identify it, harden the response, record it.
  for (const link of edgeLinks({ logger, metrics })) app.use(link.handler)

  // 2. Probes and operator endpoints, answered before anything can refuse them.
  app.use(
    createOperationsRouter({
      readiness: deps.readiness,
      isDraining: deps.isDraining ?? (() => false),
      metrics,
      metricsEnabled: env.PROMETHEUS_METRICS_ENABLED,
      internalToken: env.INTERNAL_TOKEN,
      production: env.NODE_ENV === "production",
      ...(deps.internal !== undefined && { internal: deps.internal }),
    })
  )

  // 3. API traffic: shed load first (cheapest refusal), then limit callers,
  // then spend CPU on parsing the body.
  app.use(cors({ origin: env.WEB_URL, credentials: true }))
  app.use(
    backPressure({
      bulkhead:
        deps.bulkhead ??
        new Bulkhead({
          name: "api",
          maxConcurrent: env.MAX_IN_FLIGHT_REQUESTS,
          retryAfterSeconds: 1,
        }),
      lagMs: deps.eventLoopLagMs ?? (() => 0),
      maxLagMs: env.EVENT_LOOP_LAG_SHED_MS,
      metrics,
    })
  )
  app.use(cookieParser())
  app.use(
    "/api/v1",
    callerRateLimit({
      user:
        deps.userLimiter ??
        infrastructure.createRateLimiter(
          {
            kind: "sliding-window",
            limit: env.RATE_LIMIT_USER_PER_MINUTE,
            windowSeconds: 60,
          },
          "user"
        ),
      anonymous:
        deps.anonymousLimiter ??
        infrastructure.createRateLimiter(
          {
            kind: "token-bucket",
            capacity: env.RATE_LIMIT_ANON_PER_MINUTE,
            refillPerSecond: env.RATE_LIMIT_ANON_PER_MINUTE / 60,
          },
          "anonymous"
        ),
      identify: userIdOf,
      metrics,
      onError: (error) => logger.warn({ error }, "rate limiter unavailable"),
    })
  )
  app.use(express.json({ limit: "100kb" }))
  app.use(reenterContext)

  const api = express.Router()

  api.use(noStore)
  api.use(originCheck)
  api.use("/auth", authRouter)
  api.use("/organizations", organizationsRouter)
  api.use("/members", membersRouter)
  api.use("/services", servicesRouter)
  api.use("/incidents", incidentsRouter)
  api.use("/incidents/:incidentId/comments", commentsRouter)
  api.use("/incidents/:incidentId/activities", activitiesRouter)
  api.use("/notifications", notificationsRouter)
  api.use("/bff", bffRouter)

  app.use("/api/v1", api)

  app.use(notFoundHandler)
  app.use(errorHandler)

  return app
}
