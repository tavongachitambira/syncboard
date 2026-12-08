import { exportPKCS8, exportSPKI, generateKeyPair } from "jose"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { z } from "zod"
import { ManagedService, freePort } from "../support/managed-service.js"
import {
  addMember,
  API,
  componentTestsEnabled,
  createIncident,
  createService,
  db,
  eventually,
  internalHeaders,
  registerTenant,
  requireStack,
} from "./support/world.js"

// The background work is built to run in several processes at once: the relay
// claims rows with FOR UPDATE SKIP LOCKED, the consumers of one kind share a
// consumer group, and the ledger makes a redelivered message harmless. The
// stack the other tests use runs that work inside the API process. This starts
// a second, standalone worker (src/worker.ts, the way docker/compose.yaml runs
// one) beside it, so two processes compete for the same events, and checks from
// the outside that every event still has each effect exactly once.
describe.skipIf(!componentTestsEnabled)("a second worker process", () => {
  let worker: ManagedService | undefined
  let workerUrl = ""

  beforeAll(async () => {
    const { databaseUrl, redisUrl, internalToken } = requireStack()
    // The environment schema wants a key pair; a worker never verifies a token.
    const { publicKey, privateKey } = await generateKeyPair("RS256", {
      extractable: true,
    })
    const port = await freePort()
    workerUrl = `http://127.0.0.1:${port}`
    worker = new ManagedService(
      "worker",
      "apps/api",
      {
        NODE_ENV: "test",
        LOG_LEVEL: "warn",
        WORKER_PORT: String(port),
        DATABASE_URL: databaseUrl,
        DATABASE_REPLICA_URLS: "",
        REDIS_URL: redisUrl,
        CACHE_REDIS_URL: redisUrl,
        JWT_PRIVATE_KEY: await exportPKCS8(privateKey),
        JWT_PUBLIC_KEY: await exportSPKI(publicKey),
        INTERNAL_TOKEN: internalToken,
        SERVICE_URL: workerUrl,
        OUTBOX_POLL_INTERVAL_MS: "100",
      },
      "src/worker.ts"
    )
    await worker.waitUntilReady(workerUrl)
  })

  afterAll(async () => {
    await worker?.stop()
    // Anything the worker logged at error level fails the run, as for the stack.
    expect(worker?.errors ?? []).toEqual([])
  })

  it("answers its own probes", async () => {
    const health = await fetch(`${workerUrl}/health`)
    const ready = await fetch(`${workerUrl}/ready`)

    expect(health.status).toBe(200)
    expect(await health.json()).toEqual({ status: "healthy" })
    expect(ready.status).toBe(200)
  })

  it("shares the work with the API process without doing any of it twice", async () => {
    const tenant = await registerTenant("scale-out")
    const owner = tenant.owner
    const engineer = await addMember(tenant, "ENGINEER", "Eli Engineer")
    const serviceId = await createService(owner)

    // Spread over time, so events arrive while both processes are waiting for
    // work, the way real traffic would, rather than all in one batch.
    const created = 40
    for (let index = 0; index < created; index++) {
      await createIncident(owner, serviceId, {
        title: `Scale-out incident ${index}`,
        assignees: [engineer.id],
      })
      await new Promise((resolve) => setTimeout(resolve, 25))
    }

    // Wait for the pipeline to drain: nothing left to publish, nobody behind.
    await eventually(async () => {
      const response = await owner.client.get("/internal/outbox", {
        ...internalHeaders(),
      })
      expect(response.status).toBe(200)
      expect(response.body).toMatchObject({
        data: { pending: 0, parked: 0, consumerBacklog: 0 },
      })
    }, 30_000)

    // Each consumer's effect, once per event.
    await eventually(async () => {
      expect(
        await db().auditLog.count({
          where: {
            organizationId: tenant.organizationId,
            action: "incident.created",
          },
        })
      ).toBe(created)
      expect(
        await db().notification.count({ where: { recipientId: engineer.id } })
      ).toBe(created)
    })

    const stats = await owner.client.get(`${API}/incidents/stats`)
    expect(stats.status).toBe(200)
    expect(stats.body).toMatchObject({
      data: {
        total: created,
        active: created,
        byStatus: { OPEN: created },
        activeBySeverity: { HIGH: created },
      },
    })

    // Without this the test would pass with the second worker idle and prove
    // nothing: it must have handled some of the messages itself.
    const handled = await handledByWorker()
    expect(handled).toBeGreaterThan(0)
  })

  async function handledByWorker(): Promise<number> {
    const response = await fetch(`${workerUrl}/metrics`, {
      headers: internalHeaders(),
    })
    expect(response.status).toBe(200)
    const sample = z.coerce.number()
    return (await response.text())
      .split("\n")
      .filter((line) => line.startsWith("consumer_messages_total"))
      .reduce((sum, line) => {
        const value = sample.safeParse(line.slice(line.lastIndexOf(" ") + 1))
        return value.success ? sum + value.data : sum
      }, 0)
  }
})
