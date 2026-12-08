import { randomUUID } from "node:crypto"
import { Redis } from "ioredis"
import { afterAll, describe, expect, it } from "vitest"
import {
  FixedWindowStrategy,
  InMemoryRateLimitStrategy,
  SlidingWindowStrategy,
  TokenBucketStrategy,
  type RateLimitStrategy,
} from "../src/index.ts"

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

async function consumeAll(
  limiter: RateLimitStrategy,
  times: number,
  key = "caller"
) {
  const decisions = []
  for (let i = 0; i < times; i++) decisions.push(await limiter.consume(key))
  return decisions
}

describe("in-memory strategies (deterministic clock)", () => {
  it("fixed window: rejects over the limit and resets at the boundary", async () => {
    const clock = { now: 0 }
    const limiter = new InMemoryRateLimitStrategy(
      { kind: "fixed-window", limit: 3, windowSeconds: 10 },
      () => clock.now
    )
    const decisions = await consumeAll(limiter, 4)
    expect(decisions.map((d) => d.allowed)).toEqual([true, true, true, false])
    expect(decisions[3]?.retryAfterSeconds).toBe(10)

    clock.now = 10_000
    expect((await limiter.consume("caller")).allowed).toBe(true)
  })

  it("fixed window: isolates callers", async () => {
    const limiter = new InMemoryRateLimitStrategy({
      kind: "fixed-window",
      limit: 1,
      windowSeconds: 10,
    })
    expect((await limiter.consume("a")).allowed).toBe(true)
    expect((await limiter.consume("b")).allowed).toBe(true)
    expect((await limiter.consume("a")).allowed).toBe(false)
  })

  it("sliding window: no burst at the window boundary", async () => {
    const clock = { now: 0 }
    const limiter = new InMemoryRateLimitStrategy(
      { kind: "sliding-window", limit: 2, windowSeconds: 10 },
      () => clock.now
    )
    clock.now = 9_000
    expect((await limiter.consume("c")).allowed).toBe(true)
    expect((await limiter.consume("c")).allowed).toBe(true)
    // A fixed window would have reset here; the sliding one still remembers.
    clock.now = 11_000
    const denied = await limiter.consume("c")
    expect(denied.allowed).toBe(false)
    expect(denied.retryAfterSeconds).toBe(8)

    clock.now = 19_000
    expect((await limiter.consume("c")).allowed).toBe(true)
  })

  it("token bucket: allows a burst, then refills steadily", async () => {
    const clock = { now: 0 }
    const limiter = new InMemoryRateLimitStrategy(
      { kind: "token-bucket", capacity: 2, refillPerSecond: 1 },
      () => clock.now
    )
    const burst = await consumeAll(limiter, 3)
    expect(burst.map((d) => d.allowed)).toEqual([true, true, false])
    expect(burst[2]?.retryAfterSeconds).toBe(1)

    clock.now = 1_000
    expect((await limiter.consume("caller")).allowed).toBe(true)
    expect((await limiter.consume("caller")).allowed).toBe(false)
  })
})

const redisUrl = process.env["TEST_REDIS_URL"]

describe.skipIf(!redisUrl)("Redis strategies", () => {
  // The body of a skipped suite still runs, so connect only when a test does.
  const redis = new Redis(redisUrl ?? "redis://localhost:6379", {
    lazyConnect: true,
  })
  const prefix = `rl-test-${randomUUID()}:`
  afterAll(async () => {
    const keys = await redis.keys(`${prefix}*`)
    if (keys.length > 0) await redis.del(...keys)
    await redis.quit()
  })

  it("fixed window: counts atomically and reports the remaining quota", async () => {
    const limiter = new FixedWindowStrategy(redis, {
      limit: 3,
      windowSeconds: 1,
      prefix: `${prefix}fw:`,
    })
    const decisions = await consumeAll(limiter, 4)
    expect(decisions.map((d) => d.allowed)).toEqual([true, true, true, false])
    expect(decisions.map((d) => d.remaining)).toEqual([2, 1, 0, 0])
    expect(decisions[3]?.retryAfterSeconds).toBeGreaterThanOrEqual(1)

    await sleep(1_100)
    expect((await limiter.consume("caller")).allowed).toBe(true)
  })

  it("fixed window: repairs a counter that lost its expiry", async () => {
    const limiter = new FixedWindowStrategy(redis, {
      limit: 1,
      windowSeconds: 1,
      prefix: `${prefix}repair:`,
    })
    await redis.set(`${prefix}repair:caller`, "5") // no TTL: would block forever
    expect((await limiter.consume("caller")).allowed).toBe(false)
    expect(await redis.pttl(`${prefix}repair:caller`)).toBeGreaterThan(0)
  })

  it("sliding window: enforces exactly N per rolling window", async () => {
    const limiter = new SlidingWindowStrategy(redis, {
      limit: 2,
      windowSeconds: 1,
      prefix: `${prefix}sw:`,
    })
    const decisions = await consumeAll(limiter, 3)
    expect(decisions.map((d) => d.allowed)).toEqual([true, true, false])
    expect(decisions[2]?.retryAfterSeconds).toBe(1)

    await sleep(1_100)
    expect((await limiter.consume("caller")).allowed).toBe(true)
  })

  it("token bucket: bursts up to capacity and refills over time", async () => {
    const limiter = new TokenBucketStrategy(redis, {
      capacity: 2,
      refillPerSecond: 10,
      prefix: `${prefix}tb:`,
    })
    const decisions = await consumeAll(limiter, 3)
    expect(decisions.map((d) => d.allowed)).toEqual([true, true, false])

    await sleep(250)
    expect((await limiter.consume("caller")).allowed).toBe(true)
  })

  it("serves concurrent callers without over-admitting", async () => {
    const limiter = new SlidingWindowStrategy(redis, {
      limit: 5,
      windowSeconds: 5,
      prefix: `${prefix}race:`,
    })
    const decisions = await Promise.all(
      Array.from({ length: 20 }, () => limiter.consume("caller"))
    )
    expect(decisions.filter((d) => d.allowed)).toHaveLength(5)
  })
})
