import { randomUUID } from "node:crypto"
import pino from "pino"
import { describe, expect, it } from "vitest"
import { z } from "zod"
import {
  RedisStreamsBroker,
  type Labels,
  type MetricsSink,
} from "@workspace/chassis"
import {
  outboxCleanup,
  processedMessageCleanup,
  statsDriftCheck,
} from "../../src/jobs/maintenance-tasks.js"
import {
  componentTestsEnabled,
  createIncident,
  createService,
  db,
  eventually,
  redis,
  registerTenant,
  API,
  type Tenant,
} from "./support/world.js"

const DAY_MS = 24 * 60 * 60 * 1000
const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY_MS)

describe.skipIf(!componentTestsEnabled)("outbox clean-up", () => {
  it("removes published events past retention, and keeps the rest", async () => {
    const tenant = await registerTenant("outbox-cleanup")
    const row = (id: string, extra: Record<string, Date | null>) => ({
      id,
      type: "test.cleanup",
      organizationId: tenant.organizationId,
      aggregateType: "organization",
      aggregateId: tenant.organizationId,
      actorId: tenant.owner.id,
      payload: {},
      traceparent: null,
      occurredAt: daysAgo(40),
      ...extra,
    })
    const [oldPublished, recentPublished, oldParked] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ]
    await db().outboxEvent.createMany({
      data: [
        row(oldPublished, { publishedAt: daysAgo(40) }),
        row(recentPublished, { publishedAt: daysAgo(1) }),
        // Never published, and given up on: somebody has to look at it.
        row(oldParked, { publishedAt: null, deadAt: daysAgo(40) }),
      ],
    })

    const result = await outboxCleanup(db(), 30).run()

    expect(result["deleted"]).toBeGreaterThanOrEqual(1)
    const left = await db().outboxEvent.findMany({
      where: { id: { in: [oldPublished, recentPublished, oldParked] } },
      select: { id: true },
    })
    expect(left.map((event) => event.id).sort()).toEqual(
      [recentPublished, oldParked].sort()
    )
    await db().outboxEvent.deleteMany({
      where: { id: { in: [recentPublished, oldParked] } },
    })
  })
})

describe.skipIf(!componentTestsEnabled)("dedupe ledger clean-up", () => {
  it("removes entries past retention in as many batches as it takes", async () => {
    const consumer = `test-ledger-${randomUUID()}`
    const recent = randomUUID()
    // More than one batch of a thousand.
    await db().processedMessage.createMany({
      data: Array.from({ length: 2_500 }, () => ({
        consumer,
        messageId: randomUUID(),
        processedAt: daysAgo(40),
      })),
    })
    await db().processedMessage.create({
      data: { consumer, messageId: recent, processedAt: daysAgo(1) },
    })

    const result = await processedMessageCleanup(db(), 30).run()

    expect(result["deleted"]).toBeGreaterThanOrEqual(2_500)
    expect(
      await db().processedMessage.findMany({ where: { consumer } })
    ).toEqual([expect.objectContaining({ messageId: recent })])
    await db().processedMessage.deleteMany({ where: { consumer } })
  })
})

// What the check logs when the read model disagrees with the incidents.
const driftWarning = z.object({
  level: z.number(),
  sample: z.array(
    z.object({
      organizationId: z.string(),
      dimension: z.string(),
      key: z.string(),
      actual: z.number(),
      stored: z.number(),
    })
  ),
})

class Gauges implements MetricsSink {
  drift: number | undefined
  count(): void {}
  observe(): void {}
  gauge(name: string, value: number, _labels?: Labels): void {
    if (name === "incident_stats_drift_cells") this.drift = value
  }
}

describe.skipIf(!componentTestsEnabled)("the stats drift check", () => {
  function checker() {
    const gauges = new Gauges()
    const warnings: z.infer<typeof driftWarning>[] = []
    const logger = pino(
      { level: "warn" },
      {
        write: (line: string) => {
          warnings.push(driftWarning.parse(JSON.parse(line)))
        },
      }
    )
    // The real broker and outbox, so the check stands down for events in flight
    // the same way it does in production.
    const task = statsDriftCheck({
      prisma: db(),
      broker: new RedisStreamsBroker(redis()),
      metrics: gauges,
      logger,
    })
    return { task, gauges, warnings }
  }

  // Runs the check until it was able to judge (nothing in flight).
  async function judged(
    run: () => Promise<Record<string, number>>
  ): Promise<Record<string, number>> {
    let result: Record<string, number> = {}
    await eventually(async () => {
      result = await run()
      expect(result["skipped"]).toBeUndefined()
    }, 30_000)
    return result
  }

  async function statsFor(tenant: Tenant) {
    return db().incidentStat.findMany({
      where: { organizationId: tenant.organizationId },
      orderBy: [{ dimension: "asc" }, { key: "asc" }],
    })
  }

  it("agrees with the incidents it was fed, finds each way the counters can be wrong, and agrees again once repaired", async () => {
    const tenant = await registerTenant("drift")
    const serviceId = await createService(tenant.owner, "drift-service")
    await createIncident(tenant.owner, serviceId, {
      title: "Open",
      severity: "HIGH",
    })
    const resolved = await createIncident(tenant.owner, serviceId, {
      title: "Closed",
      severity: "LOW",
    })
    const response = await tenant.owner.client.post(
      `${API}/incidents/${resolved}/resolve`
    )
    expect(response.status, response.text).toBe(200)
    // Resolving takes the incident out of the active counters, leaving a zero
    // behind, which is as good as no row.
    await eventually(async () => {
      expect(
        (await statsFor(tenant)).map(
          (stat) => `${stat.dimension}/${stat.key}=${stat.count}`
        )
      ).toEqual([
        "active_severity/HIGH=1",
        "active_severity/LOW=0",
        "status/OPEN=1",
        "status/RESOLVED=1",
      ])
    })
    const { task, gauges, warnings } = checker()

    // 1. Fed by events, the counters match.
    await judged(task.run)
    expect(
      warnings
        .flatMap((warning) => warning.sample)
        .filter((cell) => cell.organizationId === tenant.organizationId)
    ).toEqual([])

    // 2. Wrong in each of the three ways: off by a lot, missing, left over.
    await db().incidentStat.update({
      where: {
        organizationId_dimension_key: {
          organizationId: tenant.organizationId,
          dimension: "status",
          key: "OPEN",
        },
      },
      data: { count: 99 },
    })
    await db().incidentStat.delete({
      where: {
        organizationId_dimension_key: {
          organizationId: tenant.organizationId,
          dimension: "status",
          key: "RESOLVED",
        },
      },
    })
    await db().incidentStat.create({
      data: {
        organizationId: tenant.organizationId,
        dimension: "status",
        key: "STRAY",
        count: 3,
      },
    })
    const drifted = await judged(task.run)

    expect(drifted["drifted"]).toBeGreaterThanOrEqual(3)
    expect(gauges.drift).toBeGreaterThanOrEqual(3)
    const mine = warnings
      .flatMap((warning) => warning.sample)
      .filter((cell) => cell.organizationId === tenant.organizationId)
    expect(mine).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "OPEN", actual: 1, stored: 99 }),
        expect.objectContaining({ key: "RESOLVED", actual: 1, stored: 0 }),
        expect.objectContaining({ key: "STRAY", actual: 0, stored: 3 }),
      ])
    )
    expect(mine).toHaveLength(3)

    // 3. Put right, it agrees again.
    await db().incidentStat.deleteMany({
      where: { organizationId: tenant.organizationId, key: "STRAY" },
    })
    await db().incidentStat.updateMany({
      where: { organizationId: tenant.organizationId, key: "OPEN" },
      data: { count: 1 },
    })
    await db().incidentStat.create({
      data: {
        organizationId: tenant.organizationId,
        dimension: "status",
        key: "RESOLVED",
        count: 1,
      },
    })
    warnings.length = 0
    await judged(task.run)
    expect(
      warnings
        .flatMap((warning) => warning.sample)
        .filter((cell) => cell.organizationId === tenant.organizationId)
    ).toEqual([])
  })

  it("stands down while an event is waiting to be published", async () => {
    const tenant = await registerTenant("drift-in-flight")
    const { task } = checker()
    // Waiting for its next attempt an hour from now, so the relay leaves it
    // alone while the check looks: unpublished and not parked is in flight.
    const id = randomUUID()
    await db().outboxEvent.create({
      data: {
        id,
        type: "test.in-flight",
        organizationId: tenant.organizationId,
        aggregateType: "organization",
        aggregateId: tenant.organizationId,
        actorId: tenant.owner.id,
        payload: {},
        nextAttemptAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    })

    try {
      expect(await task.run()).toEqual({ skipped: 1 })
    } finally {
      await db().outboxEvent.deleteMany({ where: { id } })
    }
  })
})
