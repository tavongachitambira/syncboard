import {
  CompositeHealthCheck,
  ExponentialBackoff,
  ProbeCheck,
  type HealthCheck,
  type Lifecycle,
} from "@workspace/chassis"
import type { Router as ExpressRouter } from "express"
import type { Redis } from "ioredis"
import { ConsumerHost } from "../consumers/consumer-host.js"
import { AuditConsumer } from "../consumers/audit.consumer.js"
import { NotificationConsumer } from "../consumers/notification.consumer.js"
import { PrismaProcessedStore } from "../consumers/processed-store.js"
import { SessionConsumer } from "../consumers/session.consumer.js"
import { StatsConsumer } from "../consumers/stats.consumer.js"
import { EventLoopMonitor } from "../gateway/back-pressure.js"
import { env } from "../env.js"
import { incidentHistoryCheck } from "../jobs/incident-history-check.js"
import { JobRunner } from "../jobs/job-runner.js"
import {
  outboxCleanup,
  processedMessageCleanup,
  sagaRecovery,
  statsDriftCheck,
} from "../jobs/maintenance-tasks.js"
import { database } from "../lib/database.js"
import { eventBus } from "../lib/events.js"
import { infrastructure } from "../lib/infrastructure.js"
import { logger } from "../lib/logger.js"
import { metrics } from "../lib/metrics.js"
import { prisma } from "../lib/prisma.js"
import {
  cacheRedis,
  createQueueConnection,
  redis,
  refreshTokens,
} from "../lib/redis.js"
import { sagaOrchestrator } from "../lib/sagas.js"
import { eventPipelineHealth } from "../messaging/pipeline-health.js"
import { OutboxRelay } from "../messaging/relay.js"
import { registerOrganizationSaga } from "../modules/auth/register-organization.js"
import { NotificationService } from "../modules/notifications/notification.service.js"
import { outboxWriter } from "../lib/events.js"
import { createInternalRouter } from "./internal.router.js"

export type RuntimeRole = "web" | "worker"

export type Runtime = {
  // What /ready reports on.
  readiness: HealthCheck
  internalRouter: ExpressRouter
  // How far behind the event loop is, for load shedding.
  eventLoopLagMs: () => number
  // Adds this runtime's parts to a lifecycle, in start order.
  register(lifecycle: Lifecycle): void
}

async function closeRedis(connection: Redis): Promise<void> {
  try {
    await connection.quit()
  } catch {
    // Never connected, or already gone.
    connection.disconnect()
  }
}

// Composition root for everything behind the HTTP layer: connections, the
// event pipeline (relay, consumers), job workers and the checks that watch
// them. A web instance runs it with role "web" and, unless RUN_WORKERS=false,
// the workers too; `worker.ts` runs it with role "worker" and no API traffic.
export function buildRuntime(options: {
  instanceId: string
  role: RuntimeRole
}): Runtime {
  const serviceName =
    options.role === "web" ? env.SERVICE_NAME : `${env.SERVICE_NAME}-worker`
  const runWorkers = options.role === "worker" || env.RUN_WORKERS

  const broker = infrastructure.createBroker()
  const registry = infrastructure.createServiceRegistry()
  const monitor = new EventLoopMonitor()

  sagaOrchestrator.register(registerOrganizationSaga)

  let relay: OutboxRelay | undefined
  let consumers: ConsumerHost | undefined
  let jobs: JobRunner | undefined
  let queueConnection: Redis | undefined
  let stopWaking: (() => void) | undefined
  let lagReporter: NodeJS.Timeout | undefined

  const readiness = new CompositeHealthCheck(serviceName, [
    new ProbeCheck("database", async () => {
      await prisma.$queryRaw`SELECT 1`
    }),
    new ProbeCheck("redis", async () => {
      await redis.ping()
    }),
    ...database.replicaList.map(
      (replica) =>
        new ProbeCheck(
          `database-${replica.name}`,
          async () => {
            await replica.client.$queryRaw`SELECT 1`
          },
          { critical: false }
        )
    ),
    ...(cacheRedis === redis
      ? []
      : [
          new ProbeCheck(
            "cache",
            async () => {
              await cacheRedis.ping()
            },
            { critical: false }
          ),
        ]),
    eventPipelineHealth(prisma, broker, {
      maxOutboxAgeSeconds: env.PIPELINE_MAX_OUTBOX_AGE_SECONDS,
      maxBacklog: env.EVENT_STREAM_HIGH_WATERMARK,
    }),
  ])

  const internalRouter = createInternalRouter({
    prisma,
    broker,
    registry,
    serviceNames: [env.SERVICE_NAME, `${env.SERVICE_NAME}-worker`],
    jobs: () => jobs,
  })

  function register(lifecycle: Lifecycle): void {
    lifecycle.register({
      name: "event-loop-monitor",
      start: () => {
        monitor.start()
        lagReporter = setInterval(() => {
          metrics.gauge("event_loop_lag_seconds", monitor.lagMs / 1000)
        }, 5_000)
        lagReporter.unref()
      },
      stop: () => {
        clearInterval(lagReporter)
        monitor.stop()
      },
    })

    lifecycle.register({
      name: "database",
      // Fail at startup, not on the first request, if the database is not
      // reachable. Replicas are optional and connect when first used.
      start: async () => {
        await prisma.$queryRaw`SELECT 1`
      },
      stop: async () => {
        await Promise.all([
          prisma.$disconnect(),
          ...database.replicaList.map((replica) =>
            replica.client.$disconnect()
          ),
        ])
      },
    })

    lifecycle.register({
      name: "redis",
      start: async () => {
        await redis.connect()
        if (cacheRedis !== redis) {
          // The cache is an optimisation; the service starts without it.
          await cacheRedis.connect().catch((error: unknown) => {
            logger.warn({ error }, "cache Redis unavailable at startup")
          })
        }
      },
      stop: async () => {
        await Promise.all([
          closeRedis(redis),
          ...(cacheRedis === redis ? [] : [closeRedis(cacheRedis)]),
        ])
      },
    })

    lifecycle.register({
      name: "service-registry",
      start: () =>
        registry.register({
          name: serviceName,
          instanceId: options.instanceId,
          version: env.APP_VERSION,
          startedAt: new Date().toISOString(),
          ...(env.SERVICE_URL !== undefined && { url: env.SERVICE_URL }),
        }),
      stop: () => registry.deregister(),
    })

    if (!runWorkers) return

    lifecycle.register({
      name: "outbox-relay",
      start: () => {
        const started = new OutboxRelay({
          prisma,
          broker,
          metrics,
          logger,
          options: {
            pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
            batchSize: env.OUTBOX_BATCH_SIZE,
            maxAttempts: env.OUTBOX_MAX_ATTEMPTS,
            highWatermark: env.EVENT_STREAM_HIGH_WATERMARK,
            streamMaxLength: env.EVENT_STREAM_MAX_LEN,
            backoff: new ExponentialBackoff({ baseMs: 500, maxMs: 30_000 }),
          },
        })
        // Events committed by this process go out at once instead of waiting
        // for the next poll. Others are still picked up by polling.
        stopWaking = eventBus.subscribe("*", () => started.wake())
        started.start()
        relay = started
      },
      stop: async () => {
        stopWaking?.()
        await relay?.stop()
      },
    })

    lifecycle.register({
      name: "event-consumers",
      start: async () => {
        const store = new PrismaProcessedStore(prisma)
        const started = new ConsumerHost({
          broker,
          instanceId: options.instanceId,
          logger,
          metrics,
          consumers: [
            new AuditConsumer(store, metrics),
            new StatsConsumer(store, metrics),
            new NotificationConsumer(
              store,
              outboxWriter,
              new NotificationService(),
              metrics
            ),
            new SessionConsumer(
              store,
              { revokeAll: (userId) => refreshTokens.deleteAll(userId) },
              metrics
            ),
          ],
        })
        await started.start()
        consumers = started
      },
      stop: () => consumers?.stop(),
    })

    lifecycle.register({
      name: "jobs",
      start: async () => {
        queueConnection = createQueueConnection()
        const started = new JobRunner({
          connection: queueConnection,
          logger,
          metrics,
          tasks: [
            outboxCleanup(prisma, env.OUTBOX_RETENTION_DAYS),
            processedMessageCleanup(prisma, env.OUTBOX_RETENTION_DAYS),
            sagaRecovery(sagaOrchestrator),
            statsDriftCheck({ prisma, broker, metrics, logger }),
            incidentHistoryCheck({ prisma, metrics, logger }),
          ],
        })
        await started.start()
        jobs = started
      },
      stop: async () => {
        await jobs?.stop()
        queueConnection?.disconnect()
      },
    })
  }

  return {
    readiness,
    internalRouter,
    eventLoopLagMs: () => monitor.lagMs,
    register,
  }
}
