import { describe, expect, it, vi } from "vitest"
import {
  CacheAside,
  CircuitBreaker,
  InMemoryCache,
  RefreshAhead,
  ResilientCache,
  WriteBehind,
  WriteThrough,
  createCachingProxy,
  type Cache,
} from "../src/index.ts"

function clockedCache() {
  const clock = { now: 0 }
  return { clock, cache: new InMemoryCache(100, () => clock.now) }
}

const tick = (ms = 10): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

describe("InMemoryCache", () => {
  it("expires entries and reports the remaining TTL", async () => {
    const { cache, clock } = clockedCache()
    await cache.set("k", { a: 1 }, 10)
    expect((await cache.get("k"))?.remainingTtlMs).toBe(10_000)
    clock.now = 10_000
    expect(await cache.get("k")).toBeUndefined()
  })

  it("returns copies, so callers cannot corrupt the cached value", async () => {
    const { cache } = clockedCache()
    await cache.set("k", { list: [1] }, 10)
    const first = await cache.get<{ list: number[] }>("k")
    first?.value.list.push(2)
    expect((await cache.get<{ list: number[] }>("k"))?.value.list).toEqual([1])
  })

  it("can cache null", async () => {
    const { cache } = clockedCache()
    await cache.set("k", null, 10)
    expect((await cache.get("k"))?.value).toBeNull()
  })
})

describe("cache-aside", () => {
  it("loads on a miss, then serves from the cache", async () => {
    const { cache } = clockedCache()
    const strategy = new CacheAside()
    const load = vi.fn(() => Promise.resolve({ n: 1 }))
    const request = { cache, key: "k", ttlSeconds: 60, load }

    expect(await strategy.read(request)).toEqual({ n: 1 })
    expect(await strategy.read(request)).toEqual({ n: 1 })
    expect(load).toHaveBeenCalledTimes(1)
  })

  it("collapses concurrent misses into one load (no stampede)", async () => {
    const { cache } = clockedCache()
    const strategy = new CacheAside()
    const load = vi.fn(async () => {
      await tick(20)
      return "value"
    })
    const request = { cache, key: "k", ttlSeconds: 60, load }

    const results = await Promise.all(
      Array.from({ length: 8 }, () => strategy.read(request))
    )
    expect(results).toEqual(Array(8).fill("value"))
    expect(load).toHaveBeenCalledTimes(1)
  })

  it("write persists first, then invalidates", async () => {
    const { cache } = clockedCache()
    const strategy = new CacheAside()
    await cache.set("k", "old", 60)
    const order: string[] = []

    await strategy.write({
      cache,
      key: "k",
      ttlSeconds: 60,
      value: "new",
      persist: () => {
        order.push("persist")
        return Promise.resolve()
      },
    })

    order.push(String(await cache.get("k")))
    expect(order).toEqual(["persist", "undefined"])
  })

  it("does not invalidate when persisting fails", async () => {
    const { cache } = clockedCache()
    await cache.set("k", "old", 60)
    await expect(
      new CacheAside().write({
        cache,
        key: "k",
        ttlSeconds: 60,
        value: "new",
        persist: () => Promise.reject(new Error("db down")),
      })
    ).rejects.toThrow("db down")
    expect((await cache.get("k"))?.value).toBe("old")
  })
})

describe("write-through", () => {
  it("writes the cache and the source together", async () => {
    const { cache } = clockedCache()
    const persist = vi.fn(() => Promise.resolve())
    await new WriteThrough().write({
      cache,
      key: "k",
      ttlSeconds: 60,
      value: { v: 2 },
      persist,
    })
    expect(persist).toHaveBeenCalledWith({ v: 2 })
    expect((await cache.get("k"))?.value).toEqual({ v: 2 })
  })
})

describe("refresh-ahead", () => {
  it("serves the cached value and reloads in the background near expiry", async () => {
    const { cache, clock } = clockedCache()
    const strategy = new RefreshAhead({ refreshBelowFraction: 0.25 })
    let version = 0
    const load = vi.fn(() => Promise.resolve(`v${++version}`))
    const request = { cache, key: "k", ttlSeconds: 100, load }

    expect(await strategy.read(request)).toBe("v1")

    clock.now = 50_000
    expect(await strategy.read(request)).toBe("v1")
    expect(load).toHaveBeenCalledTimes(1)

    clock.now = 80_000
    expect(await strategy.read(request)).toBe("v1")
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    expect((await cache.get("k"))?.value).toBe("v2")
  })

  it("keeps serving the old value when the background reload fails", async () => {
    const { cache, clock } = clockedCache()
    const onRefreshError = vi.fn()
    const strategy = new RefreshAhead({ onRefreshError })
    await cache.set("k", "old", 100)
    clock.now = 90_000

    const value = await strategy.read({
      cache,
      key: "k",
      ttlSeconds: 100,
      load: () => Promise.reject(new Error("source down")),
    })
    expect(value).toBe("old")
    await vi.waitFor(() => expect(onRefreshError).toHaveBeenCalled())
  })
})

describe("write-behind", () => {
  it("coalesces repeated writes to a key and persists the last one", async () => {
    const { cache } = clockedCache()
    const strategy = new WriteBehind({ flushIntervalMs: 60_000 })
    const persist = vi.fn((_value: number) => Promise.resolve())
    const write = (value: number) =>
      strategy.write({ cache, key: "k", ttlSeconds: 60, value, persist })

    await write(1)
    await write(2)
    await write(3)
    expect(strategy.pending).toBe(1)
    expect((await cache.get("k"))?.value).toBe(3)
    expect(persist).not.toHaveBeenCalled()

    await strategy.flush()
    expect(persist).toHaveBeenCalledTimes(1)
    expect(persist).toHaveBeenCalledWith(3)
    expect(strategy.pending).toBe(0)
  })

  it("flushes on its own after the interval", async () => {
    const { cache } = clockedCache()
    const strategy = new WriteBehind({ flushIntervalMs: 10 })
    const persist = vi.fn(() => Promise.resolve())
    await strategy.write({ cache, key: "k", ttlSeconds: 60, value: 1, persist })
    await vi.waitFor(() => expect(persist).toHaveBeenCalledTimes(1))
  })

  it("flushes synchronously when the buffer is full (back pressure)", async () => {
    const { cache } = clockedCache()
    const strategy = new WriteBehind({
      flushIntervalMs: 60_000,
      maxBuffered: 2,
    })
    const persist = vi.fn(() => Promise.resolve())
    await strategy.write({ cache, key: "a", ttlSeconds: 60, value: 1, persist })
    expect(persist).not.toHaveBeenCalled()
    await strategy.write({ cache, key: "b", ttlSeconds: 60, value: 2, persist })
    expect(persist).toHaveBeenCalledTimes(2)
  })

  it("retries a failed flush, then dead-letters", async () => {
    const { cache } = clockedCache()
    const onDeadLetter = vi.fn()
    const strategy = new WriteBehind({
      flushIntervalMs: 60_000,
      maxAttempts: 2,
      onDeadLetter,
    })
    const persist = vi.fn(() => Promise.reject(new Error("db down")))
    await strategy.write({ cache, key: "k", ttlSeconds: 60, value: 1, persist })

    await strategy.flush()
    expect(strategy.pending).toBe(1)
    await strategy.flush()
    expect(strategy.pending).toBe(0)
    expect(onDeadLetter).toHaveBeenCalledWith("k", expect.any(Error))
  })

  it("stop() flushes what is left", async () => {
    const { cache } = clockedCache()
    const strategy = new WriteBehind({ flushIntervalMs: 60_000 })
    const persist = vi.fn(() => Promise.resolve())
    await strategy.write({ cache, key: "k", ttlSeconds: 60, value: 1, persist })
    await strategy.stop()
    expect(persist).toHaveBeenCalledTimes(1)
  })
})

describe("ResilientCache (a cache is an optimisation, not a dependency)", () => {
  function brokenCache(): Cache {
    const fail = (): Promise<never> => Promise.reject(new Error("redis down"))
    return { get: fail, set: fail, delete: fail }
  }

  it("treats a failing cache as a miss and drops writes", async () => {
    const onError = vi.fn()
    const cache = new ResilientCache(brokenCache(), {
      breaker: new CircuitBreaker({ name: "cache" }),
      onError,
    })
    expect(await cache.get("k")).toBeUndefined()
    await expect(cache.set("k", 1, 10)).resolves.toBeUndefined()
    await expect(cache.delete("k")).resolves.toBeUndefined()
    expect(onError).toHaveBeenCalledTimes(3)
  })

  it("stops calling the cache once the breaker opens", async () => {
    const inner = brokenCache()
    const get = vi.spyOn(inner, "get")
    const cache = new ResilientCache(inner, {
      breaker: new CircuitBreaker({ name: "cache", failureThreshold: 2 }),
    })
    for (let i = 0; i < 6; i++) await cache.get("k")
    expect(get).toHaveBeenCalledTimes(2)
  })

  it("works through CacheAside when the cache is down: the source still answers", async () => {
    const cache = new ResilientCache(brokenCache(), {
      breaker: new CircuitBreaker({ name: "cache" }),
    })
    const value = await new CacheAside().read({
      cache,
      key: "k",
      ttlSeconds: 60,
      load: () => Promise.resolve("from the database"),
    })
    expect(value).toBe("from the database")
  })
})

describe("createCachingProxy (Proxy)", () => {
  class Catalog {
    reads = 0
    writes = 0
    other = 0

    list(orgId: string): Promise<string[]> {
      this.reads += 1
      return Promise.resolve([`${orgId}-service`])
    }

    create(orgId: string): Promise<void> {
      void orgId
      this.writes += 1
      return Promise.resolve()
    }

    label(): string {
      this.other += 1
      return "catalog"
    }
  }

  function proxied() {
    const { cache } = clockedCache()
    const target = new Catalog()
    const catalog = createCachingProxy(target, cache, {
      reads: { list: { key: (orgId) => `list:${orgId}`, ttlSeconds: 60 } },
      writes: { create: { invalidates: (orgId) => [`list:${orgId}`] } },
    })
    return { catalog, target, cache }
  }

  it("answers configured reads from the cache", async () => {
    const { catalog, target } = proxied()
    expect(await catalog.list("o1")).toEqual(["o1-service"])
    expect(await catalog.list("o1")).toEqual(["o1-service"])
    expect(target.reads).toBe(1)
  })

  it("keeps tenants apart through the cache key", async () => {
    const { catalog } = proxied()
    expect(await catalog.list("o1")).toEqual(["o1-service"])
    expect(await catalog.list("o2")).toEqual(["o2-service"])
  })

  it("invalidates on configured writes", async () => {
    const { catalog, target } = proxied()
    await catalog.list("o1")
    await catalog.create("o1")
    await catalog.list("o1")
    expect(target.reads).toBe(2)
    expect(target.writes).toBe(1)
  })

  it("passes everything else straight through", () => {
    const { catalog, target } = proxied()
    expect(catalog.label()).toBe("catalog")
    expect(target.other).toBe(1)
  })
})
