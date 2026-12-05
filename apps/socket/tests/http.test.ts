import { ErrorCode } from "@workspace/shared"
import { afterEach, describe, expect, it } from "vitest"
import { startHarness, type Harness } from "./support/harness.js"
import { user } from "./support/tokens.js"

const TOKEN = "internal-token-for-tests-123"

describe("http endpoints", () => {
  let h: Harness | undefined

  afterEach(async () => {
    await h?.stop()
    h = undefined
  })

  async function get(
    path: string,
    headers: Record<string, string> = {}
  ): Promise<{ status: number; headers: Headers; body: string }> {
    if (h === undefined) throw new Error("harness not started")
    const response = await fetch(`${h.url}${path}`, { headers })
    return {
      status: response.status,
      headers: response.headers,
      body: await response.text(),
    }
  }

  describe("/health (liveness)", () => {
    it("answers healthy without touching dependencies", async () => {
      h = await startHarness()
      h.setRedisUp(false)

      const response = await get("/health")

      expect(response.status).toBe(200)
      expect(JSON.parse(response.body)).toEqual({ status: "healthy" })
      expect(response.headers.get("cache-control")).toBe("no-store")
    })
  })

  describe("/ready (readiness)", () => {
    it("is 200 while Redis is reachable", async () => {
      h = await startHarness()

      const response = await get("/ready")

      expect(response.status).toBe(200)
      expect(JSON.parse(response.body)).toMatchObject({ status: "up" })
    })

    it("is 503 when Redis is down, so the load balancer stops sending connections", async () => {
      h = await startHarness()
      h.setRedisUp(false)

      const response = await get("/ready")

      expect(response.status).toBe(503)
      expect(JSON.parse(response.body)).toMatchObject({ status: "down" })
    })

    it("is 503 while draining, before the process exits", async () => {
      h = await startHarness()
      h.setDraining(true)

      const response = await get("/ready")

      expect(response.status).toBe(503)
      expect(JSON.parse(response.body)).toEqual({ status: "draining" })
    })

    it("shows dependency detail only to the holder of the internal token", async () => {
      h = await startHarness({ internalToken: TOKEN })
      h.setRedisUp(false)

      const anonymous = JSON.parse((await get("/ready")).body)
      const wrong = JSON.parse(
        (await get("/ready", { "x-internal-token": "nope" })).body
      )
      const privileged = JSON.parse(
        (await get("/ready", { "x-internal-token": TOKEN })).body
      )
      const bearer = JSON.parse(
        (await get("/ready", { authorization: `Bearer ${TOKEN}` })).body
      )

      expect(anonymous).toEqual({ status: "down" })
      expect(wrong).toEqual({ status: "down" })
      expect(privileged).toMatchObject({
        name: "redis",
        status: "down",
        error: "redis is down",
      })
      expect(bearer).toMatchObject({ name: "redis" })
    })
  })

  describe("/metrics", () => {
    it("requires the internal token when one is configured", async () => {
      h = await startHarness({ internalToken: TOKEN })

      const attempts: Record<string, string>[] = [
        {},
        { "x-internal-token": "wrong" },
      ]
      for (const headers of attempts) {
        const response = await get("/metrics", headers)
        expect(response.status).toBe(401)
        expect(JSON.parse(response.body)).toMatchObject({
          success: false,
          error: { code: ErrorCode.INVALID_TOKEN },
        })
      }
    })

    it("exposes connection and bridge counters to the token holder", async () => {
      h = await startHarness({ internalToken: TOKEN })
      const client = await h.connect(user())
      await h.settle(client.who.organizationId, client)

      const response = await get("/metrics", { "x-internal-token": TOKEN })

      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toContain("text/plain")
      expect(response.body).toContain("socket_connections_total")
      expect(response.body).toContain(
        'socket_bridge_events_total{type="incident.created"'
      )
    })

    it("is open outside production when no token is configured", async () => {
      h = await startHarness()

      expect((await get("/metrics")).status).toBe(200)
    })

    it("does not exist in production without a token", async () => {
      h = await startHarness({ production: true })

      expect((await get("/metrics")).status).toBe(404)
    })

    it("is available in production to the token holder", async () => {
      h = await startHarness({ production: true, internalToken: TOKEN })

      expect(
        (await get("/metrics", { "x-internal-token": TOKEN })).status
      ).toBe(200)
      expect((await get("/metrics")).status).toBe(401)
    })
  })

  describe("everything else", () => {
    it("is 404 for unknown paths and for other methods", async () => {
      h = await startHarness()

      expect((await get("/nope")).status).toBe(404)
      const post = await fetch(`${h.url}/health`, { method: "POST" })
      expect(post.status).toBe(404)
    })
  })
})
