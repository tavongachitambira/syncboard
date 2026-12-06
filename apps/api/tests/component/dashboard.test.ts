import { randomUUID } from "node:crypto"
import { beforeAll, describe, expect, it } from "vitest"
import { z } from "zod"
import {
  addMember,
  API,
  componentTestsEnabled,
  createIncident,
  createService,
  eventually,
  newClient,
  redis,
  registerTenant,
  type Member,
  type Tenant,
} from "./support/world.js"

const dashboardShape = z.object({
  data: z.object({
    stats: z.object({ total: z.number(), active: z.number() }).nullable(),
    activeIncidents: z
      .array(z.object({ id: z.string(), title: z.string() }))
      .nullable(),
    services: z
      .array(z.object({ id: z.string(), name: z.string() }))
      .nullable(),
    unreadNotifications: z.number().nullable(),
    degraded: z.array(z.string()),
  }),
})
type Dashboard = z.infer<typeof dashboardShape>["data"]

describe.skipIf(!componentTestsEnabled)(
  "the dashboard (one request per screen)",
  () => {
    let tenant: Tenant
    let other: Tenant
    let admin: Member
    let engineer: Member
    let viewer: Member
    let serviceId: string
    let activeId: string
    let resolvedId: string

    const cacheKey = (): string =>
      `cache:dashboard:dashboard:${tenant.organizationId}`

    async function dashboard(
      member: Member,
      headers: Record<string, string> = {}
    ): Promise<Dashboard> {
      const response = await member.client.request(
        "GET",
        `${API}/bff/dashboard`,
        { headers }
      )
      expect(response.status, response.text).toBe(200)
      return dashboardShape.parse(response.body).data
    }

    const titlesOf = (board: Dashboard): string[] =>
      (board.activeIncidents ?? []).map((incident) => incident.title)

    beforeAll(async () => {
      tenant = await registerTenant("dashboard")
      other = await registerTenant("elsewhere")
      admin = await addMember(tenant, "ADMIN", "Ada Admin")
      engineer = await addMember(tenant, "ENGINEER", "Eli Engineer")
      viewer = await addMember(tenant, "VIEWER", "Vi Viewer")
      serviceId = await createService(admin, "dashboard-service")

      activeId = await createIncident(admin, serviceId, {
        title: "Still burning",
        assignees: [engineer.id],
      })
      resolvedId = await createIncident(admin, serviceId, { title: "Put out" })
      const resolved = await admin.client.post(
        `${API}/incidents/${resolvedId}/resolve`
      )
      expect(resolved.status, resolved.text).toBe(200)
    })

    it("needs a signed-in caller, and is not for a browser to keep", async () => {
      const anonymous = await newClient().get(`${API}/bff/dashboard`)
      const signedIn = await admin.client.get(`${API}/bff/dashboard`)

      expect(anonymous.status).toBe(401)
      expect(signedIn.headers.get("cache-control")).toBe("no-store")
    })

    it("brings the counters, the active incidents, the services and the unread count together", async () => {
      await eventually(async () => {
        const board = await dashboard(engineer, { "X-Consistency": "strong" })

        expect(board.degraded).toEqual([])
        expect(board.services?.map((service) => service.name)).toEqual([
          "dashboard-service",
        ])
        expect(board.unreadNotifications).toBe(1)
        // Only what is not resolved is active.
        const ids = board.activeIncidents?.map((incident) => incident.id)
        expect(ids).toContain(activeId)
        expect(ids).not.toContain(resolvedId)
        // The counters are fed by events, so they may trail by a moment.
        expect(board.stats).toMatchObject({ total: 2, active: 1 })
      })
    })

    it("keeps what everyone sees in the cache, and what is personal out of it", async () => {
      await redis().del(cacheKey())

      const forEngineer = await dashboard(engineer)
      expect(await redis().exists(cacheKey())).toBe(1)
      const forViewer = await dashboard(viewer)

      expect(forEngineer.unreadNotifications).toBe(1)
      expect(forViewer.unreadNotifications).toBe(0)
      expect(forViewer.activeIncidents).toEqual(forEngineer.activeIncidents)
      expect(forViewer.services).toEqual(forEngineer.services)
      expect(await redis().get(cacheKey())).not.toContain("unreadNotifications")
    })

    it("serves the cache until the caller asks for the latest", async () => {
      await redis().del(cacheKey())
      const title = `Appears later ${randomUUID().slice(0, 6)}`
      await dashboard(admin)

      await createIncident(admin, serviceId, { title })
      const cached = await dashboard(admin)
      const latest = await dashboard(admin, { "X-Consistency": "strong" })
      const afterwards = await dashboard(admin)

      expect(titlesOf(cached)).not.toContain(title)
      expect(titlesOf(latest)).toContain(title)
      // Asking for the latest also refreshes what everyone else is served.
      expect(titlesOf(afterwards)).toContain(title)
    })

    it("reloads an entry that is about to expire, without making a reader wait for it", async () => {
      await redis().del(cacheKey())
      const title = `Refreshed ahead ${randomUUID().slice(0, 6)}`
      await dashboard(admin)
      await createIncident(admin, serviceId, { title })

      // Less than a quarter of its life left (15 s): the next read is answered
      // from the entry as it is, and starts a reload.
      await redis().pexpire(cacheKey(), 3_000)
      const served = await dashboard(admin)

      expect(titlesOf(served)).not.toContain(title)
      // The reload has to land while the old entry is still alive, otherwise
      // this would pass just because the entry expired.
      await eventually(async () => {
        expect(titlesOf(await dashboard(admin))).toContain(title)
      }, 1_500)
      expect(await redis().pttl(cacheKey())).toBeGreaterThan(5_000)
    })

    it("shows another organization nothing of this one", async () => {
      const elsewhere = await dashboard(other.owner, {
        "X-Consistency": "strong",
      })

      expect(elsewhere.activeIncidents).toEqual([])
      expect(elsewhere.services).toEqual([])
      expect(elsewhere.unreadNotifications).toBe(0)
    })
  }
)
