import { describe, expect, it } from "vitest"
import {
  ConsistentHashRing,
  LruMap,
  annotateContext,
  createContext,
  currentTraceparent,
  formatTraceparent,
  getContext,
  lazySingleton,
  loadConfig,
  parseTraceparent,
  runWithContext,
} from "../src/index.ts"
import { z } from "zod"

const keys = Array.from({ length: 10_000 }, (_, i) => `org-${i}`)

describe("ConsistentHashRing", () => {
  it("maps a key to the same node every time", () => {
    const ring = new ConsistentHashRing(["a", "b", "c"])
    const again = new ConsistentHashRing(["c", "a", "b"])
    for (const key of keys.slice(0, 200)) {
      expect(ring.get(key)).toBe(ring.get(key))
      expect(again.get(key)).toBe(ring.get(key))
    }
  })

  it("spreads keys roughly evenly", () => {
    const ring = new ConsistentHashRing(["a", "b", "c"])
    const counts = new Map<string, number>()
    for (const key of keys) {
      const node = ring.get(key) ?? "none"
      counts.set(node, (counts.get(node) ?? 0) + 1)
    }
    for (const node of ["a", "b", "c"]) {
      const share = (counts.get(node) ?? 0) / keys.length
      expect(share).toBeGreaterThan(0.2)
      expect(share).toBeLessThan(0.47)
    }
  })

  it("moves only the removed node's keys when a node leaves", () => {
    const ring = new ConsistentHashRing(["a", "b", "c"])
    const before = new Map(keys.map((key) => [key, ring.get(key)]))
    ring.remove("b")
    for (const key of keys) {
      if (before.get(key) !== "b") expect(ring.get(key)).toBe(before.get(key))
      else expect(ring.get(key)).not.toBe("b")
    }
  })

  it("moves keys only onto the new node when a node joins", () => {
    const ring = new ConsistentHashRing(["a", "b", "c"])
    const before = new Map(keys.map((key) => [key, ring.get(key)]))
    ring.add("d")
    let moved = 0
    for (const key of keys) {
      const now = ring.get(key)
      if (now !== before.get(key)) {
        expect(now).toBe("d")
        moved += 1
      }
    }
    expect(moved / keys.length).toBeLessThan(0.4)
  })

  it("getN returns the owner first, then distinct fallbacks in a stable order", () => {
    const ring = new ConsistentHashRing(["a", "b", "c"])
    const order = ring.getN("org-1", 3)
    expect(order).toHaveLength(3)
    expect(new Set(order).size).toBe(3)
    expect(order[0]).toBe(ring.get("org-1"))
    expect(ring.getN("org-1", 10)).toEqual(order)
  })

  it("handles an empty ring", () => {
    expect(new ConsistentHashRing().get("x")).toBeUndefined()
    expect(new ConsistentHashRing().getN("x", 2)).toEqual([])
  })
})

describe("LruMap", () => {
  it("evicts the least recently used key", () => {
    const lru = new LruMap<string, number>(2)
    lru.set("a", 1)
    lru.set("b", 2)
    lru.get("a")
    lru.set("c", 3)
    expect(lru.get("b")).toBeUndefined()
    expect(lru.get("a")).toBe(1)
    expect(lru.get("c")).toBe(3)
  })
})

describe("request context and W3C traceparent", () => {
  const traceId = "4bf92f3577b34da6a3ce929d0e0e4736"
  const spanId = "00f067aa0ba902b7"

  it("parses a valid traceparent", () => {
    expect(parseTraceparent(`00-${traceId}-${spanId}-01`)).toEqual({
      traceId,
      parentSpanId: spanId,
    })
  })

  it.each([
    ["undefined", undefined],
    ["garbage", "not-a-traceparent"],
    ["all-zero trace id", `00-${"0".repeat(32)}-${spanId}-01`],
    ["all-zero span id", `00-${traceId}-${"0".repeat(16)}-01`],
    ["forbidden version", `ff-${traceId}-${spanId}-01`],
    ["short trace id", `00-abcd-${spanId}-01`],
  ])("rejects %s", (_label, value) => {
    expect(parseTraceparent(value)).toBeNull()
  })

  it("continues the incoming trace with a new span", () => {
    const context = createContext({ traceparent: `00-${traceId}-${spanId}-01` })
    expect(context.traceId).toBe(traceId)
    expect(context.spanId).not.toBe(spanId)
    expect(context.spanId).toMatch(/^[0-9a-f]{16}$/)
  })

  it("starts a new trace when the header is missing or invalid", () => {
    const a = createContext({ traceparent: "bad" })
    const b = createContext()
    expect(a.traceId).toMatch(/^[0-9a-f]{32}$/)
    expect(a.traceId).not.toBe(b.traceId)
  })

  it("accepts a sane request id and replaces a hostile one", () => {
    expect(createContext({ requestId: "req-123.abc" }).requestId).toBe(
      "req-123.abc"
    )
    const replaced = createContext({ requestId: 'x"\n{"forged":true}' })
    expect(replaced.requestId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it("carries the context across awaits and exposes a traceparent", async () => {
    expect(getContext()).toBeUndefined()
    expect(currentTraceparent()).toBeNull()

    const context = createContext({ traceparent: `00-${traceId}-${spanId}-01` })
    await runWithContext(context, async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      annotateContext({ userId: "user-1" })
      expect(getContext()?.userId).toBe("user-1")
      expect(currentTraceparent()).toBe(formatTraceparent(context))
      expect(currentTraceparent()).toContain(traceId)
    })
    expect(getContext()).toBeUndefined()
  })
})

describe("lazySingleton", () => {
  it("builds once, on first use", () => {
    let built = 0
    const get = lazySingleton(() => ({ id: ++built }))
    expect(built).toBe(0)
    expect(get()).toBe(get())
    expect(built).toBe(1)
    get.reset()
    expect(get().id).toBe(2)
  })
})

describe("loadConfig (externalized configuration)", () => {
  const schema = z.object({ PORT: z.coerce.number().int().default(4000) })

  it("returns the parsed, typed configuration", () => {
    expect(loadConfig(schema, { PORT: "8080" })).toEqual({ PORT: 8080 })
    expect(loadConfig(schema, {})).toEqual({ PORT: 4000 })
  })

  it("fails fast with a readable message on invalid configuration", () => {
    const fail = (message: string): never => {
      throw new Error(message)
    }
    expect(() => loadConfig(schema, { PORT: "abc" }, fail)).toThrow(
      /Invalid environment/
    )
  })
})
