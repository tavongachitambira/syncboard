import { randomUUID } from "node:crypto"
import { beforeAll, describe, expect, it } from "vitest"
import { z } from "zod"
import {
  addMember,
  API,
  componentTestsEnabled,
  createIncident,
  createService,
  db,
  eventually,
  idOf,
  listOf,
  registerTenant,
  type Member,
  type Tenant,
} from "./support/world.js"

// Two organizations share every table and every cache. Whatever one does, the
// other must not see it, change it, or learn that it exists.
describe.skipIf(!componentTestsEnabled)("tenant isolation", () => {
  let a: Tenant
  let b: Tenant
  let aEngineer: Member
  let aService: string
  let aIncident: string
  let aComment: string
  let bService: string
  let bIncident: string

  beforeAll(async () => {
    a = await registerTenant("alpha")
    b = await registerTenant("bravo")
    aEngineer = await addMember(a, "ENGINEER", "Alpha Engineer")
    aService = await createService(a.owner, "alpha-api")
    bService = await createService(b.owner, "bravo-api")
    aIncident = await createIncident(a.owner, aService, {
      assignees: [aEngineer.id],
    })
    bIncident = await createIncident(b.owner, bService)
    const comment = await a.owner.client.post(
      `${API}/incidents/${aIncident}/comments`,
      { content: "Alpha's private note" }
    )
    expect(comment.status, comment.text).toBe(201)
    aComment = idOf(comment)
  })

  describe("incidents", () => {
    it("are not listed for the other organization", async () => {
      const response = await b.owner.client.get(`${API}/incidents?limit=100`)

      expect(response.status).toBe(200)
      const ids = listOf(response).map((incident) =>
        typeof incident === "object" && incident !== null && "id" in incident
          ? incident.id
          : undefined
      )
      expect(ids).toContain(bIncident)
      expect(ids).not.toContain(aIncident)
    })

    it.each([
      ["read", (c: Member) => c.client.get(`${API}/incidents/${aIncident}`)],
      [
        "edited",
        (c: Member) =>
          c.client.patch(`${API}/incidents/${aIncident}`, {
            title: "Hijacked",
            version: 1,
          }),
      ],
      [
        "resolved",
        (c: Member) => c.client.post(`${API}/incidents/${aIncident}/resolve`),
      ],
      [
        "replayed",
        (c: Member) => c.client.get(`${API}/incidents/${aIncident}/history`),
      ],
      [
        "audited",
        (c: Member) => c.client.get(`${API}/incidents/${aIncident}/activities`),
      ],
    ])("cannot be %s by the other organization", async (_name, act) => {
      const response = await act(b.owner)

      expect(response.status).toBe(404)
      expect(response.body).toMatchObject({
        error: { code: "INCIDENT_NOT_FOUND" },
      })
    })

    it("were left untouched by those attempts", async () => {
      const response = await a.owner.client.get(`${API}/incidents/${aIncident}`)

      expect(response.body).toMatchObject({
        data: { title: "Checkout returns 500", status: "OPEN", version: 1 },
      })
    })

    it("cannot be opened on another organization's service", async () => {
      const response = await b.owner.client.post(`${API}/incidents`, {
        title: "On someone else's service",
        severity: "LOW",
        serviceId: aService,
      })

      expect(response.status).toBeGreaterThanOrEqual(400)
      expect(response.status).toBeLessThan(500)
      const stored = await db().incident.count({
        where: { title: "On someone else's service" },
      })
      expect(stored).toBe(0)
    })

    it("cannot be assigned to another organization's member", async () => {
      const onCreate = await b.owner.client.post(`${API}/incidents`, {
        title: "Assigning a stranger",
        severity: "LOW",
        serviceId: bService,
        assignees: [aEngineer.id],
      })
      const later = await b.owner.client.post(
        `${API}/incidents/${bIncident}/assignments`,
        { memberId: aEngineer.id }
      )

      for (const response of [onCreate, later]) {
        expect(response.status).toBeGreaterThanOrEqual(400)
        expect(response.status).toBeLessThan(500)
      }
      expect(
        await db().incidentAssignee.count({
          where: { incidentId: bIncident, userId: aEngineer.id },
        })
      ).toBe(0)
    })

    it("ignore an organization id smuggled into the request", async () => {
      const response = await b.owner.client.post(`${API}/incidents`, {
        title: "Smuggled organization",
        severity: "LOW",
        serviceId: bService,
        organizationId: a.organizationId,
      })

      expect(response.status, response.text).toBe(201)
      expect(response.body).toMatchObject({
        data: { organizationId: b.organizationId },
      })
    })
  })

  describe("comments", () => {
    it("cannot be read, added to, or removed across organizations", async () => {
      const read = await b.owner.client.get(
        `${API}/incidents/${aIncident}/comments`
      )
      const add = await b.owner.client.post(
        `${API}/incidents/${aIncident}/comments`,
        { content: "Hello from bravo" }
      )
      const remove = await b.owner.client.delete(
        `${API}/incidents/${aIncident}/comments/${aComment}`
      )

      for (const response of [read, add, remove]) {
        expect(response.status).toBe(404)
      }
      expect(await db().comment.count({ where: { id: aComment } })).toBe(1)
    })
  })

  describe("services", () => {
    it("are listed only for their own organization, also from the cache", async () => {
      // Twice, so the second answer comes from the cache.
      for (let read = 0; read < 2; read++) {
        const mine = listOf(await a.owner.client.get(`${API}/services`))
        const theirs = listOf(await b.owner.client.get(`${API}/services`))

        expect(names(mine)).toEqual(["alpha-api"])
        expect(names(theirs)).toEqual(["bravo-api"])
      }
    })

    it("cannot be renamed or deleted by the other organization", async () => {
      const rename = await b.owner.client.patch(`${API}/services/${aService}`, {
        name: "taken-over",
      })
      const remove = await b.owner.client.delete(`${API}/services/${aService}`)

      expect(rename.status).toBe(404)
      expect(remove.status).toBe(404)
      expect(rename.body).toMatchObject({
        error: { code: "SERVICE_NOT_FOUND" },
      })
    })

    it("may reuse a name another organization already has", async () => {
      const response = await b.owner.client.post(`${API}/services`, {
        name: "alpha-api",
      })

      expect(response.status, response.text).toBe(201)
    })
  })

  describe("members", () => {
    it("are listed only for their own organization", async () => {
      const mine = listOf(await a.owner.client.get(`${API}/members`))
      const theirs = listOf(await b.owner.client.get(`${API}/members`))

      expect(idsOf(mine).sort()).toEqual([a.owner.id, aEngineer.id].sort())
      expect(idsOf(theirs)).toEqual([b.owner.id])
    })

    it("cannot be promoted or removed by the other organization", async () => {
      const promote = await b.owner.client.patch(
        `${API}/members/${aEngineer.id}/role`,
        { role: "ADMIN" }
      )
      const remove = await b.owner.client.delete(
        `${API}/members/${aEngineer.id}`
      )

      expect(promote.status).toBe(404)
      expect(remove.status).toBe(404)
      const stored = await db().user.findUnique({
        where: { id: aEngineer.id },
        select: { role: true },
      })
      expect(stored?.role).toBe("ENGINEER")
    })
  })

  describe("organization", () => {
    it("always means the caller's own", async () => {
      const mine = await a.owner.client.get(`${API}/organizations/current`)
      const theirs = await b.owner.client.get(`${API}/organizations/current`)

      expect(mine.body).toMatchObject({ data: { id: a.organizationId } })
      expect(theirs.body).toMatchObject({ data: { id: b.organizationId } })
    })

    it("is renamed for the caller only", async () => {
      const name = `Renamed ${randomUUID().slice(0, 8)}`
      const before = await a.owner.client.get(`${API}/organizations/current`)

      const renamed = await b.owner.client.patch(
        `${API}/organizations/current`,
        { name }
      )
      const after = await a.owner.client.get(`${API}/organizations/current`)

      expect(renamed.status, renamed.text).toBe(200)
      expect(after.body).toEqual(before.body)
    })
  })

  describe("what is derived from incidents", () => {
    it("counts only the organization's own incidents", async () => {
      const totalFor = async (tenant: Tenant): Promise<number> =>
        statsShape.parse(
          (await tenant.owner.client.get(`${API}/incidents/stats`)).body
        ).data.total

      const storedForB = await db().incident.count({
        where: { organizationId: b.organizationId },
      })

      // The read model is fed by events, so it may trail the writes for a
      // moment: alpha opened one incident, bravo as many as are stored.
      await eventually(async () => {
        expect(await totalFor(a)).toBe(1)
        expect(await totalFor(b)).toBe(storedForB)
      })
    })
  })
})

const statsShape = z.object({ data: z.object({ total: z.number() }) })

function names(list: unknown[]): string[] {
  return list.map((item) =>
    typeof item === "object" && item !== null && "name" in item
      ? String(item.name)
      : ""
  )
}

function idsOf(list: unknown[]): string[] {
  return list.map((item) =>
    typeof item === "object" && item !== null && "id" in item
      ? String(item.id)
      : ""
  )
}
