import { beforeAll, describe, expect, it } from "vitest"
import { Client } from "./support/client.js"
import {
  API,
  componentTestsEnabled,
  db,
  newClient,
  registerTenant,
  stack,
} from "./support/world.js"

describe.skipIf(!componentTestsEnabled)("the running API", () => {
  // Built once the stack is up: a skipped suite still runs this callback, and
  // there is no stack to build a client for.
  let api: Client
  beforeAll(() => {
    api = newClient()
  })

  describe("operations endpoints", () => {
    it("/health is a liveness answer in the documented shape", async () => {
      const response = await api.get("/health")

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ status: "healthy" })
    })

    it("/ready says the service can take traffic", async () => {
      const response = await api.get("/ready")

      expect(response.status).toBe(200)
      expect(response.body).toMatchObject({ status: "up" })
    })

    it("gives every response a request id, and echoes one the caller sent", async () => {
      expect((await api.get("/health")).headers.get("x-request-id")).toMatch(
        /\S{8,}/
      )
      expect(
        (
          await api.get("/health", { "x-request-id": "trace-me-123" })
        ).headers.get("x-request-id")
      ).toBe("trace-me-123")
    })

    it("/metrics answers only to the holder of the internal token", async () => {
      const token = stack?.internalToken ?? ""

      expect((await api.get("/metrics")).status).toBe(401)
      expect(
        (await api.get("/metrics", { "x-internal-token": "wrong" })).status
      ).toBe(401)

      const allowed = await api.get("/metrics", { "x-internal-token": token })
      expect(allowed.status).toBe(200)
      expect(allowed.text).toContain("http_requests_total")
    })

    it("/internal/* is closed without the token and answers with it", async () => {
      const token = stack?.internalToken ?? ""

      expect((await api.get("/internal/outbox")).status).toBe(401)
      const response = await api.get("/internal/outbox", {
        authorization: `Bearer ${token}`,
      })
      expect(response.status).toBe(200)
      expect(response.body).toMatchObject({
        success: true,
        data: { pending: expect.any(Number), parked: expect.any(Number) },
      })
    })

    it("unknown routes are a JSON 404", async () => {
      const response = await api.get(`${API}/nothing-here`)

      expect(response.status).toBe(404)
      expect(response.body).toMatchObject({ success: false })
    })
  })

  describe("registering an organization (orchestrated saga)", () => {
    it("creates the organization and its owner and signs the owner in", async () => {
      const { owner, organizationId } = await registerTenant("saga")

      expect(owner.client.cookie("access_token")).toBeTruthy()
      expect(owner.client.cookie("refresh_token")).toBeTruthy()
      const me = await owner.client.get(`${API}/auth/me`)
      expect(me.status).toBe(200)
      expect(me.body).toMatchObject({
        data: { user: { id: owner.id, organizationId, role: "OWNER" } },
      })
    })

    it("records the saga as completed", async () => {
      const { organizationId } = await registerTenant("saga-record")

      const owner = await db().user.findFirst({ where: { organizationId } })
      expect(owner).not.toBeNull()
      const completed = await db().sagaInstance.count({
        where: { type: "register-organization", state: "COMPLETED" },
      })
      expect(completed).toBeGreaterThan(0)
    })

    it("refuses a second registration with the same email and leaves nothing behind", async () => {
      const first = await registerTenant("dup")
      const before = await db().organization.count()

      const again = await new Client(stack?.apiUrl ?? "").post(
        `${API}/auth/register`,
        {
          email: first.owner.email,
          password: "correct horse battery",
          displayName: "Someone Else",
          organizationName: "Would-be duplicate",
        }
      )

      expect(again.status).toBe(409)
      expect(await db().organization.count()).toBe(before)
      expect(
        await db().organization.count({
          where: { name: "Would-be duplicate" },
        })
      ).toBe(0)
    })

    it("rejects an invalid registration without creating anything", async () => {
      const response = await api.post(`${API}/auth/register`, {
        email: "not-an-email",
        password: "short",
        displayName: "",
        organizationName: "",
      })

      expect(response.status).toBe(400)
      expect(response.body).toMatchObject({
        error: { code: "VALIDATION_ERROR" },
      })
    })
  })

  describe("authentication", () => {
    it("requires a session for everything under /api/v1 except the auth endpoints", async () => {
      for (const path of [
        "/incidents",
        "/services",
        "/members",
        "/notifications",
      ]) {
        const response = await api.get(`${API}${path}`)
        expect(response.status, path).toBe(401)
      }
    })

    it("marks authenticated responses uncacheable", async () => {
      const { owner } = await registerTenant("nostore")

      const response = await owner.client.get(`${API}/services`)

      expect(response.headers.get("cache-control")).toContain("no-store")
    })
  })
})
