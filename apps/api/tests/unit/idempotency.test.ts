import { ErrorCode } from "@workspace/shared"
import { describe, expect, it, vi } from "vitest"
import {
  fingerprintOf,
  idempotently,
  InMemoryIdempotencyStore,
  type IdempotencyStore,
} from "../../src/lib/idempotency.js"
import { deferred, rejection } from "../support/thrown.js"

const response = { status: 201, body: { data: { id: "incident-1" } } }
const request = {
  scope: "org-1:user-1:POST /incidents",
  key: "6f1e4b1a",
  input: { title: "Checkout returns 500", severity: "HIGH" },
}

describe("idempotently", () => {
  it("runs the work once and answers a repeat with the recorded response", async () => {
    const store = new InMemoryIdempotencyStore()
    const work = vi.fn(() => Promise.resolve(response))

    const first = await idempotently({ store, ...request }, work)
    const repeat = await idempotently({ store, ...request }, work)

    expect(work).toHaveBeenCalledTimes(1)
    expect(first).toEqual({ ...response, replayed: false })
    expect(repeat).toEqual({ ...response, replayed: true })
  })

  it("recognises the same request whatever order its fields were written in", async () => {
    const store = new InMemoryIdempotencyStore()
    const work = vi.fn(() => Promise.resolve(response))

    await idempotently(
      { store, ...request, input: { b: { y: 2, x: 1 }, a: [1, 2] } },
      work
    )
    const repeat = await idempotently(
      { store, ...request, input: { a: [1, 2], b: { x: 1, y: 2 } } },
      work
    )

    expect(repeat.replayed).toBe(true)
    expect(work).toHaveBeenCalledTimes(1)
  })

  it("refuses a key reused for a different request, without running anything", async () => {
    const store = new InMemoryIdempotencyStore()
    await idempotently({ store, ...request }, () => Promise.resolve(response))
    const work = vi.fn(() => Promise.resolve(response))

    const error = await rejection(() =>
      idempotently(
        { store, ...request, input: { ...request.input, severity: "LOW" } },
        work
      )
    )

    expect(error).toMatchObject({
      code: ErrorCode.IDEMPOTENCY_KEY_REUSED,
      statusCode: 422,
    })
    expect(work).not.toHaveBeenCalled()
  })

  it("tells a second request with the same key to wait while the first still runs", async () => {
    const store = new InMemoryIdempotencyStore()
    const running = deferred<typeof response>()
    const first = idempotently({ store, ...request }, () => running.promise)
    const work = vi.fn(() => Promise.resolve(response))

    const error = await rejection(() =>
      idempotently({ store, ...request }, work)
    )

    expect(error).toMatchObject({
      code: ErrorCode.REQUEST_IN_PROGRESS,
      statusCode: 409,
      retryAfterSeconds: 1,
    })
    expect(work).not.toHaveBeenCalled()

    running.resolve(response)
    expect((await first).replayed).toBe(false)
  })

  it("never runs the work twice when the same request arrives in parallel", async () => {
    const store = new InMemoryIdempotencyStore()
    const work = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      return response
    })

    const outcomes = await Promise.allSettled(
      Array.from({ length: 8 }, () => idempotently({ store, ...request }, work))
    )

    expect(work).toHaveBeenCalledTimes(1)
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1)
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") {
        expect(outcome.reason).toMatchObject({
          code: ErrorCode.REQUEST_IN_PROGRESS,
        })
      }
    }
  })

  it("lets the client retry after a failure: nothing is recorded", async () => {
    const store = new InMemoryIdempotencyStore()
    const failing = vi.fn(() => Promise.reject(new Error("database down")))

    await expect(idempotently({ store, ...request }, failing)).rejects.toThrow(
      "database down"
    )
    const retry = await idempotently({ store, ...request }, () =>
      Promise.resolve(response)
    )

    expect(retry).toEqual({ ...response, replayed: false })
  })

  it("keeps keys apart by scope: one user's key cannot collide with another's", async () => {
    const store = new InMemoryIdempotencyStore()
    const work = vi.fn(() => Promise.resolve(response))

    await idempotently({ store, ...request, scope: "org-1:user-1" }, work)
    await idempotently({ store, ...request, scope: "org-1:user-2" }, work)

    expect(work).toHaveBeenCalledTimes(2)
  })

  it("forgets a response when its retention is over", async () => {
    let now = 1_000_000
    const store = new InMemoryIdempotencyStore(() => now)
    const work = vi.fn(() => Promise.resolve(response))
    const options = { store, ...request, retentionSeconds: 60 }

    await idempotently(options, work)
    now += 59_000
    expect((await idempotently(options, work)).replayed).toBe(true)
    now += 2_000
    expect((await idempotently(options, work)).replayed).toBe(false)
    expect(work).toHaveBeenCalledTimes(2)
  })

  it("frees a key whose request died, once the lock time has passed", async () => {
    let now = 1_000_000
    const store = new InMemoryIdempotencyStore(() => now)
    const work = vi.fn(() => Promise.resolve(response))
    // A request that took the key and never finished (the process was killed).
    void idempotently(
      { store, ...request, lockSeconds: 30 },
      () => new Promise(() => undefined)
    )

    now += 29_000
    expect(
      await rejection(() => idempotently({ store, ...request }, work))
    ).toMatchObject({ code: ErrorCode.REQUEST_IN_PROGRESS })
    now += 2_000
    expect((await idempotently({ store, ...request }, work)).replayed).toBe(
      false
    )
  })

  describe("when the store itself fails", () => {
    const broken = (failing: "claim" | "save"): IdempotencyStore => {
      const inner = new InMemoryIdempotencyStore()
      return {
        claim: (key, entry, ttl) =>
          failing === "claim"
            ? Promise.reject(new Error("redis down"))
            : inner.claim(key, entry, ttl),
        save: (key, entry, ttl) =>
          failing === "save"
            ? Promise.reject(new Error("redis down"))
            : inner.save(key, entry, ttl),
        release: (key) => inner.release(key),
      }
    }

    it("refuses the request with 503 instead of risking a duplicate", async () => {
      const onStoreError = vi.fn()
      const work = vi.fn(() => Promise.resolve(response))

      const error = await rejection(() =>
        idempotently({ store: broken("claim"), ...request, onStoreError }, work)
      )

      expect(error).toMatchObject({
        code: ErrorCode.SERVICE_UNAVAILABLE,
        statusCode: 503,
      })
      expect(work).not.toHaveBeenCalled()
      expect(onStoreError).toHaveBeenCalledOnce()
    })

    it("still answers when only recording the response failed, and reports it", async () => {
      const onStoreError = vi.fn()

      const result = await idempotently(
        { store: broken("save"), ...request, onStoreError },
        () => Promise.resolve(response)
      )

      expect(result).toEqual({ ...response, replayed: false })
      expect(onStoreError).toHaveBeenCalledOnce()
    })
  })
})

describe("fingerprintOf", () => {
  it("is the same for equal requests however their fields are ordered", () => {
    expect(fingerprintOf({ a: 1, b: { c: 2, d: 3 } })).toBe(
      fingerprintOf({ b: { d: 3, c: 2 }, a: 1 })
    )
  })

  it("differs when a value, a field or an array's order differs", () => {
    const base = fingerprintOf({ a: 1, list: [1, 2] })

    expect(fingerprintOf({ a: 2, list: [1, 2] })).not.toBe(base)
    expect(fingerprintOf({ a: 1, list: [2, 1] })).not.toBe(base)
    expect(fingerprintOf({ a: 1, list: [1, 2], extra: true })).not.toBe(base)
  })
})
