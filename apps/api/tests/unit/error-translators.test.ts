import {
  BackpressureError,
  CircuitOpenError,
  TimeoutError,
} from "@workspace/chassis"
import { ErrorCode } from "@workspace/shared"
import express from "express"
import request from "supertest"
import { describe, expect, it } from "vitest"
import {
  errorHandler,
  translateError,
  type ErrorTranslator,
} from "../../src/middleware/error-handler.js"
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  RequestInProgressError,
  ServiceUnavailableError,
  ValidationError,
} from "../../src/lib/errors.js"

describe("error translators (chain of responsibility)", () => {
  it.each([
    [
      "a validation error",
      new ValidationError({ title: "Required" }),
      { status: 400, code: "VALIDATION_ERROR", details: { title: "Required" } },
    ],
    [
      "a missing resource",
      new NotFoundError("Incident"),
      { status: 404, code: "INCIDENT_NOT_FOUND" },
    ],
    ["a refusal", new AuthorizationError(), { status: 403, code: "FORBIDDEN" }],
    [
      "a conflict",
      new ConflictError("Stale."),
      { status: 409, code: "CONFLICT" },
    ],
  ])("turns %s into its own status and code", (_name, error, expected) => {
    expect(translateError(error)).toMatchObject(expected)
  })

  it("carries a retry delay for errors that have one", () => {
    expect(translateError(new RequestInProgressError(3))).toMatchObject({
      status: 409,
      code: ErrorCode.REQUEST_IN_PROGRESS,
      retryAfterSeconds: 3,
    })
    expect(
      translateError(new ServiceUnavailableError("busy", 7))
    ).toMatchObject({ status: 503, retryAfterSeconds: 7 })
  })

  it.each([
    ["entity.parse.failed", 400],
    ["entity.too.large", 413],
    ["encoding.unsupported", 415],
    ["charset.unsupported", 415],
  ])("treats a body-parser %s as the client's mistake: %i", (type, status) => {
    expect(
      translateError(Object.assign(new Error("body"), { type }))
    ).toMatchObject({ status, code: ErrorCode.VALIDATION_ERROR })
  })

  it("answers 503 with a hint when the server shed load, a circuit is open or a call timed out", () => {
    expect(
      translateError(new BackpressureError("queue full", 4))
    ).toMatchObject({
      status: 503,
      code: ErrorCode.SERVICE_UNAVAILABLE,
      retryAfterSeconds: 4,
    })
    expect(translateError(new CircuitOpenError("redis", 2_300))).toMatchObject({
      status: 503,
      retryAfterSeconds: 3,
    })
    expect(translateError(new CircuitOpenError("redis", 40))).toMatchObject({
      retryAfterSeconds: 1,
    })
    expect(translateError(new TimeoutError("query", 2_000))).toMatchObject({
      status: 503,
      retryAfterSeconds: 1,
    })
  })

  it("does not recognise what it does not know", () => {
    expect(translateError(new Error("boom"))).toBeNull()
    expect(translateError("a string")).toBeNull()
    expect(
      translateError(Object.assign(new Error(), { type: "other" }))
    ).toBeNull()
    expect(translateError(null)).toBeNull()
  })

  it("lets the first translator that recognises an error win, and passes on the rest", () => {
    const first: ErrorTranslator = {
      translate: (error) =>
        error instanceof RangeError
          ? { status: 418, code: "TEAPOT", message: "first" }
          : null,
    }
    const second: ErrorTranslator = {
      translate: () => ({ status: 500, code: "SECOND", message: "second" }),
    }

    expect(translateError(new RangeError(), [first, second])).toMatchObject({
      code: "TEAPOT",
    })
    expect(translateError(new TypeError(), [first, second])).toMatchObject({
      code: "SECOND",
    })
  })
})

describe("errorHandler over HTTP", () => {
  function appThrowing(error: unknown) {
    const app = express()
    app.get("/", () => {
      throw error
    })
    app.use(errorHandler)
    return app
  }

  it("answers with the error envelope and a Retry-After header", async () => {
    const response = await request(
      appThrowing(new ServiceUnavailableError("busy", 5))
    ).get("/")

    expect(response.status).toBe(503)
    expect(response.headers["retry-after"]).toBe("5")
    expect(response.body).toEqual({
      success: false,
      error: { code: "SERVICE_UNAVAILABLE", message: "busy" },
    })
  })

  it("includes field details for validation failures", async () => {
    const response = await request(
      appThrowing(new ValidationError({ title: "Required" }))
    ).get("/")

    expect(response.body.error.details).toEqual({ title: "Required" })
  })

  it("hides the cause of an unexpected failure from the client", async () => {
    const response = await request(
      appThrowing(new Error("password=hunter2 leaked in a stack"))
    ).get("/")

    expect(response.status).toBe(500)
    expect(response.body).toEqual({
      success: false,
      error: {
        code: ErrorCode.INTERNAL_ERROR,
        message: "An unexpected error occurred.",
      },
    })
    expect(JSON.stringify(response.body)).not.toContain("hunter2")
  })

  it("turns a malformed JSON body into a 400, not a 500", async () => {
    const app = express()
    app.use(express.json())
    app.post("/", (_req, res) => res.json({ ok: true }))
    app.use(errorHandler)

    const response = await request(app)
      .post("/")
      .set("content-type", "application/json")
      .send("{not json")

    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe(ErrorCode.VALIDATION_ERROR)
  })

  it("turns an oversized body into a 413", async () => {
    const app = express()
    app.use(express.json({ limit: "10b" }))
    app.post("/", (_req, res) => res.json({ ok: true }))
    app.use(errorHandler)

    const response = await request(app)
      .post("/")
      .set("content-type", "application/json")
      .send({ padding: "x".repeat(100) })

    expect(response.status).toBe(413)
  })
})
