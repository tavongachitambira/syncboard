import type { RateLimitDecision, RateLimitStrategy } from "@workspace/chassis"
import express from "express"
import request from "supertest"
import { describe, expect, it, vi } from "vitest"
import { errorHandler } from "../../src/middleware/error-handler.js"
import { limitBy } from "../../src/middleware/rate-limit.js"

const strategyAnswering = (decision: RateLimitDecision): RateLimitStrategy => ({
  name: "test",
  consume: async () => decision,
})

function appLimitedBy(decision: RateLimitDecision, onLimited?: () => void) {
  const app = express()
  app.get(
    "/",
    limitBy(
      strategyAnswering(decision),
      (req) => req.ip ?? "unknown",
      onLimited
    ),
    (_req, res) => {
      res.json({ reached: true })
    }
  )
  app.use(errorHandler)
  return app
}

describe("limitBy", () => {
  it("lets a request through and does not report it as limited", async () => {
    const onLimited = vi.fn()

    const response = await request(
      appLimitedBy(
        { allowed: true, limit: 5, remaining: 4, retryAfterSeconds: 0 },
        onLimited
      )
    ).get("/")

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ reached: true })
    expect(onLimited).not.toHaveBeenCalled()
  })

  it("refuses a limited request with 429 and the wait, and reports it once", async () => {
    const onLimited = vi.fn()

    const response = await request(
      appLimitedBy(
        { allowed: false, limit: 5, remaining: 0, retryAfterSeconds: 42 },
        onLimited
      )
    ).get("/")

    expect(response.status).toBe(429)
    expect(response.headers["retry-after"]).toBe("42")
    expect(response.body).toMatchObject({
      success: false,
      error: { code: "RATE_LIMITED" },
    })
    expect(onLimited).toHaveBeenCalledOnce()
  })

  it("refuses a limited request when nobody is listening for the report", async () => {
    const response = await request(
      appLimitedBy({
        allowed: false,
        limit: 1,
        remaining: 0,
        retryAfterSeconds: 1,
      })
    ).get("/")

    expect(response.status).toBe(429)
  })
})
