import { randomBytes, randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { beforeAll, describe, expect, it } from "vitest"
import { z } from "zod"
import {
  ConsumerGroup,
  EVENT_STREAM,
  acceptEvent,
  domainEventSchema,
  type DomainEvent,
} from "@workspace/shared"
import { toJsonObject } from "../../src/lib/json.js"
import { auditVisitor } from "../../src/visitors/audit.visitor.js"
import {
  addMember,
  API,
  apiUrl,
  componentTestsEnabled,
  createIncident,
  createService,
  db,
  eventually,
  idOf,
  internalHeaders,
  redis,
  registerTenant,
  type Member,
  type Tenant,
} from "./support/world.js"

// What the pipeline does after a request has returned: events written with the
// change, published by the relay, consumed once each, traced end to end.
describe.skipIf(!componentTestsEnabled)("the event pipeline", () => {
  let tenant: Tenant
  let owner: Member
  let admin: Member
  let engineer: Member
  let serviceId: string

  beforeAll(async () => {
    tenant = await registerTenant("pipeline")
    owner = tenant.owner
    admin = await addMember(tenant, "ADMIN", "Ada Admin")
    engineer = await addMember(tenant, "ENGINEER", "Eli Engineer")
    serviceId = await createService(admin, "pipeline-service")
  })

  // Everything on the stream, checked against the shared contract on the way.
  async function streamEvents(): Promise<DomainEvent[]> {
    const entries = await redis().xrange(EVENT_STREAM, "-", "+")
    return entries.flatMap(([, fields]) => {
      const at = fields.indexOf("event")
      const raw = at >= 0 ? fields[at + 1] : undefined
      return raw === undefined ? [] : [domainEventSchema.parse(JSON.parse(raw))]
    })
  }

  const outboxOf = (organizationId: string) =>
    db().outboxEvent.findMany({
      where: { organizationId },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    })

  const settled = (organizationId: string) =>
    eventually(async () => {
      expect(
        await db().outboxEvent.count({
          where: { organizationId, publishedAt: null, deadAt: null },
        })
      ).toBe(0)
    })

  // Retries `find` until it returns something.
  async function waitFor<T>(find: () => Promise<T | undefined>): Promise<T> {
    let found: T | undefined
    await eventually(async () => {
      found = await find()
      expect(found).toBeDefined()
    })
    if (found === undefined) throw new Error("not found")
    return found
  }

  // Every event of the organization has been handled by every consumer that
  // keeps a ledger, so what they wrote is complete.
  async function consumedEverything(organizationId: string): Promise<void> {
    await settled(organizationId)
    const ids = (
      await db().outboxEvent.findMany({
        where: { organizationId },
        select: { id: true },
      })
    ).map((row) => row.id)
    await eventually(async () => {
      for (const consumer of [
        ConsumerGroup.AUDIT,
        ConsumerGroup.STATS,
        ConsumerGroup.NOTIFICATIONS,
        ConsumerGroup.SESSIONS,
      ]) {
        expect(
          await db().processedMessage.count({
            where: { consumer, messageId: { in: ids } },
          }),
          consumer
        ).toBe(ids.length)
      }
    })
  }

  async function metrics(): Promise<string> {
    const response = await fetch(`${apiUrl()}/metrics`, {
      headers: internalHeaders(),
    })
    expect(response.status).toBe(200)
    return response.text()
  }

  describe("outbox and relay", () => {
    it("record an event with the change and publish it to the stream", async () => {
      const incident = await createIncident(owner, serviceId, {
        title: "Pipeline check",
        assignees: [engineer.id],
      })

      // The event was committed with the incident, before the relay ran.
      const written = (await outboxOf(tenant.organizationId)).filter(
        (row) => row.aggregateId === incident
      )
      expect(written.map((row) => row.type)).toEqual(
        expect.arrayContaining(["incident.created"])
      )

      await settled(tenant.organizationId)
      const published = await outboxOf(tenant.organizationId)
      expect(published.every((row) => row.publishedAt !== null)).toBe(true)

      // And it is on the stream, as the shared contract describes it.
      const onStream = await streamEvents()
      const ids = new Set(onStream.map((event) => event.id))
      for (const row of published) expect(ids.has(row.id)).toBe(true)
    })

    it("keep the order in which an incident's changes happened", async () => {
      const incident = await createIncident(owner, serviceId, {
        title: "Ordered",
      })
      await owner.client.patch(`${API}/incidents/${incident}`, {
        title: "Ordered, renamed",
        version: 1,
      })
      await owner.client.post(`${API}/incidents/${incident}/resolve`)
      await settled(tenant.organizationId)

      const types = (await outboxOf(tenant.organizationId))
        .filter((row) => row.aggregateId === incident)
        .map((row) => row.type)

      expect(types.indexOf("incident.created")).toBeLessThan(
        types.indexOf("incident.updated")
      )
      expect(types.indexOf("incident.updated")).toBeLessThan(
        types.indexOf("incident.resolved")
      )
    })

    it("leave nothing behind for a change that was refused", async () => {
      const before = await db().outboxEvent.count({
        where: { organizationId: tenant.organizationId },
      })

      // The service does not exist, so the whole unit of work is abandoned.
      const refused = await owner.client.post(`${API}/incidents`, {
        title: "Never happened",
        severity: "LOW",
        serviceId: randomUUID(),
      })

      expect(refused.status).toBeGreaterThanOrEqual(400)
      expect(
        await db().outboxEvent.count({
          where: { organizationId: tenant.organizationId },
        })
      ).toBe(before)
      expect(
        await db().incident.count({ where: { title: "Never happened" } })
      ).toBe(0)
    })
  })

  describe("tracing", () => {
    it("follows the caller's trace from the request into the events and the audit trail", async () => {
      const traceId = randomBytes(16).toString("hex")
      const response = await owner.client.post(
        `${API}/incidents`,
        { title: "Traced", severity: "LOW", serviceId },
        { traceparent: `00-${traceId}-${randomBytes(8).toString("hex")}-01` }
      )
      const incident = idOf(response)

      const rows = await db().outboxEvent.findMany({
        where: { aggregateId: incident },
      })
      expect(rows.length).toBeGreaterThan(0)
      for (const row of rows) {
        expect(row.traceparent).toMatch(
          new RegExp(`^00-${traceId}-[0-9a-f]{16}-0[01]$`)
        )
      }

      // Written by another step, later, in the same trace.
      await eventually(async () => {
        const audit = await db().auditLog.findMany({
          where: { resourceId: incident },
        })
        expect(audit.length).toBeGreaterThan(0)
        for (const row of audit) expect(row.traceId).toBe(traceId)
      })
    })

    it("starts a trace of its own when the caller did not send one", async () => {
      const first = idOf(
        await owner.client.post(`${API}/incidents`, {
          title: "Untraced one",
          severity: "LOW",
          serviceId,
        })
      )
      const second = idOf(
        await owner.client.post(`${API}/incidents`, {
          title: "Untraced two",
          severity: "LOW",
          serviceId,
        })
      )

      const traceOf = async (aggregateId: string): Promise<string> => {
        const row = await db().outboxEvent.findFirst({ where: { aggregateId } })
        const match = /^00-([0-9a-f]{32})-[0-9a-f]{16}-0[01]$/.exec(
          row?.traceparent ?? ""
        )
        expect(match, row?.traceparent ?? "no traceparent").not.toBeNull()
        return match?.[1] ?? ""
      }

      expect(await traceOf(first)).not.toBe(await traceOf(second))
    })
  })

  describe("audit trail", () => {
    it("records each audited event once, with who did it, and nothing else", async () => {
      const incident = await createIncident(owner, serviceId, {
        title: "Audited",
      })
      await owner.client.post(`${API}/incidents/${incident}/assignments`, {
        memberId: engineer.id,
      })
      await owner.client.post(`${API}/incidents/${incident}/comments`, {
        content: "A comment that must not be copied into the audit trail",
      })
      await owner.client.patch(`${API}/incidents/${incident}`, {
        severity: "CRITICAL",
        version: 1,
      })
      await owner.client.post(`${API}/incidents/${incident}/resolve`)
      await admin.client.patch(`${API}/members/${engineer.id}/role`, {
        role: "VIEWER",
      })
      await admin.client.post(`${API}/members/invite`, {
        email: `audited-${randomUUID().slice(0, 8)}@example.test`,
        role: "VIEWER",
      })
      await settled(tenant.organizationId)

      const events = (await outboxOf(tenant.organizationId)).map((row) =>
        domainEventSchema.parse({
          id: row.id,
          type: row.type,
          organizationId: row.organizationId,
          aggregateType: row.aggregateType,
          aggregateId: row.aggregateId,
          occurredAt: row.occurredAt.toISOString(),
          actorId: row.actorId,
          traceparent: row.traceparent,
          schemaVersion: 1,
          payload: row.payload,
        })
      )
      const audited = events.filter(
        (event) => acceptEvent(event, auditVisitor) !== null
      )
      expect(audited.length).toBeGreaterThan(5)

      await eventually(async () => {
        const rows = await db().auditLog.findMany({
          where: { organizationId: tenant.organizationId },
        })
        // One row per audited event, under the event's own id.
        expect(rows.map((row) => row.id).sort()).toEqual(
          audited.map((event) => event.id).sort()
        )
      })

      const rows = await db().auditLog.findMany({
        where: { organizationId: tenant.organizationId },
      })
      const actions = new Set(rows.map((row) => row.action))
      for (const action of [
        "incident.created",
        "incident.assignment.created",
        "incident.comment.created",
        "incident.updated",
        "incident.resolved",
        "member.role.changed",
        "member.invited",
        "service.created",
      ]) {
        expect(actions.has(action), action).toBe(true)
      }
      // Fine-grained views of a change are not audited twice.
      expect(actions.has("incident.status.changed")).toBe(false)
      expect(actions.has("incident.severity.changed")).toBe(false)

      const byOwner = rows.filter((row) => row.action === "incident.created")
      expect(byOwner.every((row) => row.actorId === owner.id)).toBe(true)
      // Identifiers and what changed; never the text people wrote or addresses.
      const text = JSON.stringify(rows.map((row) => row.metadata))
      expect(text).not.toContain("must not be copied")
      expect(text).not.toContain("@example.test")
    })
  })

  describe("consumers", () => {
    it("handle a message that is delivered again exactly as if it came once", async () => {
      const incident = await createIncident(owner, serviceId, {
        title: "Delivered twice",
      })
      const assigned = await owner.client.post(
        `${API}/incidents/${incident}/assignments`,
        { memberId: engineer.id }
      )
      expect(assigned.status, assigned.text).toBe(201)

      // The assignment event as it was published...
      const original = await waitFor(async () =>
        (await streamEvents()).find(
          (event) =>
            event.type === "incident.assignment.created" &&
            event.payload.incidentId === incident
        )
      )
      // ...and, with everything before it, handled by every consumer.
      await consumedEverything(tenant.organizationId)

      const duplicates = async (): Promise<number> =>
        metricValue(await metrics(), "consumer_messages_total", {
          result: "duplicate",
        })
      const stat = (): Promise<number> =>
        db()
          .incidentStat.aggregate({
            _sum: { count: true },
            where: { organizationId: tenant.organizationId },
          })
          .then((sum) => sum._sum.count ?? 0)

      const notifications = await db().notification.count({
        where: { recipientId: engineer.id },
      })
      const auditRows = await db().auditLog.count({
        where: { organizationId: tenant.organizationId },
      })
      const stats = await stat()
      const before = await duplicates()

      for (let times = 0; times < 2; times++) {
        await redis().xadd(
          EVENT_STREAM,
          "*",
          "event",
          JSON.stringify(original),
          "type",
          original.type
        )
      }

      // Every consumer group sees both copies and recognises them.
      await eventually(async () => {
        expect(await duplicates()).toBeGreaterThanOrEqual(before + 2)
      })
      expect(
        await db().notification.count({ where: { recipientId: engineer.id } })
      ).toBe(notifications)
      expect(
        await db().auditLog.count({
          where: { organizationId: tenant.organizationId },
        })
      ).toBe(auditRows)
      expect(await stat()).toBe(stats)
      const handled = await db().processedMessage.count({
        where: { messageId: original.id },
      })
      expect(handled).toBeGreaterThan(0)
    })
  })

  describe("operating it", () => {
    it("reports where events stand", async () => {
      const response = await fetch(`${apiUrl()}/internal/outbox`, {
        headers: internalHeaders(),
      })
      const body: unknown = await response.json()

      expect(response.status).toBe(200)
      expect(body).toMatchObject({
        success: true,
        data: {
          pending: expect.any(Number),
          parked: expect.any(Number),
          consumerBacklog: expect.any(Number),
        },
      })
    })

    it("puts a parked event back in line, and the relay then publishes it", async () => {
      const fixtures = z
        .record(z.string(), z.record(z.string(), z.unknown()))
        .parse(
          JSON.parse(
            readFileSync(
              new URL("../contract/events-v1.json", import.meta.url),
              "utf8"
            )
          )
        )
      const id = randomUUID()
      const event = domainEventSchema.parse({
        ...fixtures["organization.updated"],
        id,
        organizationId: tenant.organizationId,
        aggregateId: tenant.organizationId,
        actorId: owner.id,
        occurredAt: new Date().toISOString(),
        payload: {
          organization: {
            id: tenant.organizationId,
            name: "Parked and retried",
            slug: "parked-and-retried",
            createdAt: new Date().toISOString(),
          },
        },
      })
      await db().outboxEvent.create({
        data: {
          id,
          type: event.type,
          organizationId: event.organizationId,
          aggregateType: event.aggregateType,
          aggregateId: event.aggregateId,
          actorId: event.actorId,
          payload: toJsonObject(event.payload),
          traceparent: event.traceparent,
          occurredAt: new Date(event.occurredAt),
          attempts: 5,
          lastError: "parked by the test",
          deadAt: new Date(),
        },
      })

      const status = async (): Promise<{ parked: number }> => {
        const response = await fetch(`${apiUrl()}/internal/outbox`, {
          headers: internalHeaders(),
        })
        return z
          .object({ data: z.object({ parked: z.number() }) })
          .parse(await response.json()).data
      }
      expect((await status()).parked).toBeGreaterThanOrEqual(1)
      // Parked means left alone: it is not published while it is parked.
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect(
        (await db().outboxEvent.findUnique({ where: { id } }))?.publishedAt
      ).toBeNull()

      const retried = await fetch(`${apiUrl()}/internal/outbox/${id}/retry`, {
        method: "POST",
        headers: internalHeaders(),
      })
      expect(retried.status).toBe(200)

      await eventually(async () => {
        const row = await db().outboxEvent.findUnique({ where: { id } })
        expect(row).toMatchObject({ deadAt: null, attempts: 0 })
        expect(row?.publishedAt).not.toBeNull()
      })
      await eventually(async () => {
        expect(await db().auditLog.count({ where: { id } })).toBe(1)
      })

      // Only a parked event can be retried.
      const again = await fetch(`${apiUrl()}/internal/outbox/${id}/retry`, {
        method: "POST",
        headers: internalHeaders(),
      })
      expect(again.status).toBe(404)
    })

    it("lists the instances that announced themselves", async () => {
      const response = await fetch(`${apiUrl()}/internal/instances`, {
        headers: internalHeaders(),
      })
      const body: unknown = await response.json()

      expect(response.status).toBe(200)
      expect(body).toMatchObject({
        success: true,
        data: expect.arrayContaining([
          expect.objectContaining({ name: "syncboard-api" }),
        ]),
      })
    })

    it("does not know a job it was not given", async () => {
      const response = await fetch(`${apiUrl()}/internal/jobs/no-such-job`, {
        method: "POST",
        headers: internalHeaders(),
      })

      expect(response.status).toBe(404)
    })

    it("counts what it did, in the form a monitor reads", async () => {
      const text = await metrics()

      for (const name of [
        "http_requests_total",
        "domain_events_total",
        "outbox_published_total",
        "consumer_messages_total",
        "incidents_created_total",
      ]) {
        expect(metricValue(text, name, {}), name).toBeGreaterThan(0)
      }
      expect(
        metricValue(text, "domain_events_total", { type: "incident.created" })
      ).toBeGreaterThan(0)
    })
  })
})

// The sum of the series of `name` whose labels include all of `labels`, from
// the Prometheus text format.
function metricValue(
  text: string,
  name: string,
  labels: Record<string, string>
): number {
  let total = 0
  for (const line of text.split("\n")) {
    if (!line.startsWith(`${name}{`) && !line.startsWith(`${name} `)) continue
    const match = /^[^{ ]+(?:\{([^}]*)\})? ([0-9.eE+-]+)$/.exec(line)
    if (match === null) continue
    const present = new Map(
      [...(match[1] ?? "").matchAll(/(\w+)="([^"]*)"/g)].map(
        ([, key, value]) => [key ?? "", value ?? ""] as const
      )
    )
    if (
      Object.entries(labels).every(([key, value]) => present.get(key) === value)
    ) {
      total += Number(match[2])
    }
  }
  return total
}
