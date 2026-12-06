import { randomUUID } from "node:crypto"
import { beforeAll, describe, expect, it } from "vitest"
import {
  addMember,
  API,
  componentTestsEnabled,
  createIncident,
  createService,
  eventually,
  idOf,
  listOf,
  registerTenant,
  type Member,
  type Tenant,
} from "./support/world.js"

describe.skipIf(!componentTestsEnabled)("incidents", () => {
  let tenant: Tenant
  let owner: Member
  let engineer: Member
  let viewer: Member
  let serviceId: string

  beforeAll(async () => {
    tenant = await registerTenant("incidents")
    owner = tenant.owner
    engineer = await addMember(tenant, "ENGINEER", "Ben Engineer")
    viewer = await addMember(tenant, "VIEWER", "Vera Viewer")
    serviceId = await createService(owner, "payments")
  })

  describe("creating", () => {
    it("opens an incident at version 1 with its assignees", async () => {
      const response = await owner.client.post(`${API}/incidents`, {
        title: "Checkout returns 500",
        severity: "HIGH",
        serviceId,
        assignees: [engineer.id],
      })

      expect(response.status, response.text).toBe(201)
      expect(response.body).toMatchObject({
        success: true,
        data: {
          title: "Checkout returns 500",
          severity: "HIGH",
          status: "OPEN",
          version: 1,
          serviceId,
          organizationId: tenant.organizationId,
          assignees: [{ id: engineer.id, displayName: "Ben Engineer" }],
        },
      })
    })

    it("explains what is wrong with the input, field by field", async () => {
      const response = await owner.client.post(`${API}/incidents`, {
        title: "",
        severity: "SEVERE",
        serviceId: "not-a-uuid",
      })

      expect(response.status).toBe(400)
      expect(response.body).toMatchObject({
        error: {
          code: "VALIDATION_ERROR",
          details: {
            title: expect.any(String),
            severity: expect.any(String),
            serviceId: expect.any(String),
          },
        },
      })
    })

    it("refuses a service that does not exist", async () => {
      const response = await owner.client.post(`${API}/incidents`, {
        title: "Ghost service",
        severity: "LOW",
        serviceId: randomUUID(),
      })

      expect(response.status).toBe(404)
      expect(response.body).toMatchObject({
        error: { code: "SERVICE_NOT_FOUND" },
      })
    })

    it("is open to engineers and closed to viewers", async () => {
      const asEngineer = await engineer.client.post(`${API}/incidents`, {
        title: "From an engineer",
        severity: "LOW",
        serviceId,
      })
      const asViewer = await viewer.client.post(`${API}/incidents`, {
        title: "From a viewer",
        severity: "LOW",
        serviceId,
      })

      expect(asEngineer.status).toBe(201)
      expect(asViewer.status).toBe(403)
      expect(asViewer.body).toMatchObject({ error: { code: "FORBIDDEN" } })
    })

    it("refuses an assignee who is not a member of the organization", async () => {
      const response = await owner.client.post(`${API}/incidents`, {
        title: "Stranger assigned",
        severity: "LOW",
        serviceId,
        assignees: [randomUUID()],
      })

      expect(response.status).toBeGreaterThanOrEqual(400)
      expect(response.status).toBeLessThan(500)
    })
  })

  describe("reading", () => {
    it("lists, filters and pages", async () => {
      const own = await registerTenant("incidents-list")
      const service = await createService(own.owner)
      await createIncident(own.owner, service, {
        title: "Disk full",
        severity: "LOW",
      })
      await createIncident(own.owner, service, {
        title: "Disk failing",
        severity: "HIGH",
      })
      await createIncident(own.owner, service, {
        title: "DNS down",
        severity: "HIGH",
      })

      const all = await own.owner.client.get(`${API}/incidents`)
      const high = await own.owner.client.get(`${API}/incidents?severity=HIGH`)
      const search = await own.owner.client.get(`${API}/incidents?q=disk`)
      const paged = await own.owner.client.get(
        `${API}/incidents?limit=2&page=2`
      )

      expect(listOf(all)).toHaveLength(3)
      expect(listOf(high)).toHaveLength(2)
      expect(listOf(search)).toHaveLength(2)
      expect(listOf(paged)).toHaveLength(1)
      expect(all.body).toMatchObject({
        pagination: { total: 3, page: 1 },
      })
    })

    it("pages stably: every incident appears exactly once across pages", async () => {
      const own = await registerTenant("incidents-paging")
      const service = await createService(own.owner)
      const created = new Set<string>()
      for (let n = 0; n < 5; n++) {
        created.add(
          await createIncident(own.owner, service, { title: `Same title` })
        )
      }

      const seen: string[] = []
      for (const page of [1, 2, 3]) {
        const response = await own.owner.client.get(
          `${API}/incidents?limit=2&page=${page}&sort=severity&order=asc`
        )
        for (const item of listOf(response)) {
          seen.push((item as { id: string }).id)
        }
      }

      expect(seen).toHaveLength(5)
      expect(new Set(seen)).toEqual(created)
    })

    it("returns one incident, and 404 for one that does not exist", async () => {
      const id = await createIncident(owner, serviceId)

      expect((await viewer.client.get(`${API}/incidents/${id}`)).status).toBe(
        200
      )
      const missing = await owner.client.get(`${API}/incidents/${randomUUID()}`)
      expect(missing.status).toBe(404)
      expect(missing.body).toMatchObject({
        error: { code: "INCIDENT_NOT_FOUND" },
      })
      // An id that cannot be one of ours is simply an incident that is not there.
      expect(
        (await owner.client.get(`${API}/incidents/not-a-uuid`)).status
      ).toBe(404)
    })
  })

  describe("editing (optimistic versioning)", () => {
    it("applies a change and moves the version on", async () => {
      const id = await createIncident(owner, serviceId)

      const response = await owner.client.patch(`${API}/incidents/${id}`, {
        status: "INVESTIGATING",
        severity: "CRITICAL",
        version: 1,
      })

      expect(response.status, response.text).toBe(200)
      expect(response.body).toMatchObject({
        data: { status: "INVESTIGATING", severity: "CRITICAL", version: 2 },
      })
    })

    it("refuses a change based on a version that is no longer current", async () => {
      const id = await createIncident(owner, serviceId)
      await owner.client.patch(`${API}/incidents/${id}`, {
        title: "First writer",
        version: 1,
      })

      const stale = await engineer.client.patch(`${API}/incidents/${id}`, {
        title: "Second writer, stale",
        version: 1,
      })

      expect(stale.status).toBe(409)
      const current = await owner.client.get(`${API}/incidents/${id}`)
      expect(current.body).toMatchObject({
        data: { title: "First writer", version: 2 },
      })
    })

    it("lets exactly one of two simultaneous edits win", async () => {
      const id = await createIncident(owner, serviceId)

      const [a, b] = await Promise.all([
        owner.client.patch(`${API}/incidents/${id}`, {
          title: "A",
          version: 1,
        }),
        engineer.client.patch(`${API}/incidents/${id}`, {
          title: "B",
          version: 1,
        }),
      ])

      expect([a.status, b.status].sort()).toEqual([200, 409])
    })

    it("is closed to viewers", async () => {
      const id = await createIncident(owner, serviceId)

      const response = await viewer.client.patch(`${API}/incidents/${id}`, {
        title: "nope",
        version: 1,
      })

      expect(response.status).toBe(403)
    })

    it("needs the version and at least one change", async () => {
      const id = await createIncident(owner, serviceId)

      expect(
        (await owner.client.patch(`${API}/incidents/${id}`, { title: "x" }))
          .status
      ).toBe(400)
      expect(
        (await owner.client.patch(`${API}/incidents/${id}`, { version: 1 }))
          .status
      ).toBe(400)
    })
  })

  describe("assignments", () => {
    it("assigns a member, once, and unassigns them", async () => {
      const id = await createIncident(owner, serviceId)

      const assigned = await owner.client.post(
        `${API}/incidents/${id}/assignments`,
        {
          memberId: engineer.id,
        }
      )
      const again = await owner.client.post(
        `${API}/incidents/${id}/assignments`,
        {
          memberId: engineer.id,
        }
      )
      const removed = await owner.client.delete(
        `${API}/incidents/${id}/assignments/${engineer.id}`
      )

      expect(assigned.status).toBe(201)
      expect(assigned.body).toMatchObject({
        data: { assignees: [{ id: engineer.id }] },
      })
      expect(again.status).toBe(409)
      expect(removed.status).toBe(200)
      expect(removed.body).toMatchObject({ data: { assignees: [] } })
    })

    it("cannot unassign someone who is not assigned", async () => {
      const id = await createIncident(owner, serviceId)

      const response = await owner.client.delete(
        `${API}/incidents/${id}/assignments/${engineer.id}`
      )

      expect(response.status).toBe(404)
    })
  })

  describe("resolving", () => {
    it("resolves once; after that the incident is closed to changes", async () => {
      const id = await createIncident(owner, serviceId)

      const resolved = await owner.client.post(`${API}/incidents/${id}/resolve`)
      const again = await owner.client.post(`${API}/incidents/${id}/resolve`)
      const edit = await owner.client.patch(`${API}/incidents/${id}`, {
        title: "too late",
        version: 2,
      })
      const assign = await owner.client.post(
        `${API}/incidents/${id}/assignments`,
        {
          memberId: engineer.id,
        }
      )

      expect(resolved.status, resolved.text).toBe(200)
      expect(resolved.body).toMatchObject({
        data: { status: "RESOLVED", resolvedAt: expect.any(String) },
      })
      for (const refused of [again, edit, assign]) {
        expect(refused.status).toBe(422)
        expect(refused.body).toMatchObject({
          error: { code: "INCIDENT_ALREADY_RESOLVED" },
        })
      }
    })

    it("is closed to viewers", async () => {
      const id = await createIncident(owner, serviceId)

      expect(
        (await viewer.client.post(`${API}/incidents/${id}/resolve`)).status
      ).toBe(403)
    })
  })

  describe("history (replayed from the activity trail)", () => {
    it("agrees with the stored incident after every kind of change", async () => {
      const id = await createIncident(owner, serviceId, {
        assignees: [engineer.id],
      })
      await owner.client.patch(`${API}/incidents/${id}`, {
        status: "INVESTIGATING",
        title: "Checkout is down",
        version: 1,
      })
      await owner.client.patch(`${API}/incidents/${id}`, {
        severity: "CRITICAL",
        version: 2,
      })
      await owner.client.post(`${API}/incidents/${id}/assignments`, {
        memberId: owner.id,
      })
      await owner.client.delete(
        `${API}/incidents/${id}/assignments/${engineer.id}`
      )
      await owner.client.post(`${API}/incidents/${id}/resolve`)

      const response = await owner.client.get(`${API}/incidents/${id}/history`)

      expect(response.status, response.text).toBe(200)
      expect(response.body).toMatchObject({
        data: { consistent: true, differences: [] },
      })
      const timeline = (
        response.body as { data: { timeline: { type: string }[] } }
      ).data.timeline
      // One PATCH that changes the title and the status records the title
      // first; resolving records RESOLVED alone.
      expect(timeline.map((entry) => entry.type)).toEqual([
        "INCIDENT_CREATED",
        "TITLE_CHANGED",
        "STATUS_CHANGED",
        "SEVERITY_CHANGED",
        "ASSIGNED",
        "UNASSIGNED",
        "RESOLVED",
      ])
    })

    it("lists the activity trail too", async () => {
      const id = await createIncident(owner, serviceId)
      await owner.client.patch(`${API}/incidents/${id}`, {
        severity: "LOW",
        version: 1,
      })

      const response = await owner.client.get(
        `${API}/incidents/${id}/activities`
      )

      expect(response.status).toBe(200)
      expect(listOf(response).length).toBeGreaterThanOrEqual(2)
    })
  })

  describe("comments", () => {
    let incidentId: string
    let commentId: string

    beforeAll(async () => {
      incidentId = await createIncident(owner, serviceId)
      const created = await engineer.client.post(
        `${API}/incidents/${incidentId}/comments`,
        { content: "Looking now" }
      )
      expect(created.status, created.text).toBe(201)
      commentId = idOf(created)
    })

    it("belongs to its author, shown with their name", async () => {
      const list = await owner.client.get(
        `${API}/incidents/${incidentId}/comments`
      )

      expect(list.body).toMatchObject({
        data: [
          {
            id: commentId,
            content: "Looking now",
            author: { id: engineer.id, displayName: "Ben Engineer" },
          },
        ],
      })
    })

    it("cannot be posted by a viewer, or empty", async () => {
      expect(
        (
          await viewer.client.post(`${API}/incidents/${incidentId}/comments`, {
            content: "hi",
          })
        ).status
      ).toBe(403)
      expect(
        (
          await engineer.client.post(
            `${API}/incidents/${incidentId}/comments`,
            {
              content: "   ",
            }
          )
        ).status
      ).toBe(400)
    })

    it("can be edited only by its author, even by an owner", async () => {
      const byOwner = await owner.client.patch(
        `${API}/incidents/${incidentId}/comments/${commentId}`,
        { content: "hijacked" }
      )
      const byAuthor = await engineer.client.patch(
        `${API}/incidents/${incidentId}/comments/${commentId}`,
        { content: "Rolled back the deploy" }
      )

      expect(byOwner.status).toBe(403)
      expect(byAuthor.status).toBe(200)
      expect(byAuthor.body).toMatchObject({
        data: { content: "Rolled back the deploy" },
      })
    })

    it("can be deleted by its author or by an admin, not by another engineer", async () => {
      const another = await addMember(tenant, "ENGINEER")
      const mine = idOf(
        await engineer.client.post(`${API}/incidents/${incidentId}/comments`, {
          content: "mine",
        })
      )
      const ownersToo = idOf(
        await engineer.client.post(`${API}/incidents/${incidentId}/comments`, {
          content: "also mine",
        })
      )

      const byPeer = await another.client.delete(
        `${API}/incidents/${incidentId}/comments/${mine}`
      )
      const byAuthor = await engineer.client.delete(
        `${API}/incidents/${incidentId}/comments/${mine}`
      )
      const byOwner = await owner.client.delete(
        `${API}/incidents/${incidentId}/comments/${ownersToo}`
      )
      const twice = await owner.client.delete(
        `${API}/incidents/${incidentId}/comments/${ownersToo}`
      )

      expect(byPeer.status).toBe(403)
      expect(byAuthor.status).toBe(204)
      expect(byOwner.status).toBe(204)
      expect(twice.status).toBe(404)
    })
  })

  describe("statistics (a read model fed by events)", () => {
    it("counts incidents by status and, while unresolved, by severity", async () => {
      const own = await registerTenant("incidents-stats")
      const service = await createService(own.owner)
      const first = await createIncident(own.owner, service, {
        severity: "HIGH",
      })
      await createIncident(own.owner, service, { severity: "HIGH" })
      await createIncident(own.owner, service, { severity: "LOW" })
      await own.owner.client.patch(`${API}/incidents/${first}`, {
        status: "INVESTIGATING",
        version: 1,
      })
      await own.owner.client.post(`${API}/incidents/${first}/resolve`)

      await eventually(async () => {
        const response = await own.owner.client.get(`${API}/incidents/stats`)
        expect(response.body).toMatchObject({
          data: {
            total: 3,
            active: 2,
            byStatus: { OPEN: 2, INVESTIGATING: 0, RESOLVED: 1 },
            activeBySeverity: { HIGH: 1, LOW: 1, CRITICAL: 0, MEDIUM: 0 },
          },
        })
      })
    })

    it("starts at zero for a new organization", async () => {
      const own = await registerTenant("incidents-stats-empty")

      const response = await own.owner.client.get(`${API}/incidents/stats`)

      expect(response.body).toMatchObject({
        data: { total: 0, active: 0 },
      })
    })
  })
})
