import { describe, expect, it } from "vitest"
import { pages } from "../src/iteration/iterators.ts"

describe("pages", () => {
  it("walks every page in order and stops after the last", async () => {
    const data = [1, 2, 3, 4, 5]
    const requested: (number | undefined)[] = []

    const seen: number[][] = []
    for await (const page of pages<number, number>(async (cursor) => {
      requested.push(cursor)
      const start = cursor ?? 0
      const items = data.slice(start, start + 2)
      const next = start + 2 < data.length ? start + 2 : undefined
      return { items, next }
    })) {
      seen.push(page)
    }

    expect(seen).toEqual([[1, 2], [3, 4], [5]])
    expect(requested).toEqual([undefined, 2, 4])
  })

  it("stops fetching when the consumer stops", async () => {
    let fetched = 0
    for await (const _page of pages<number, number>(async (cursor) => {
      fetched += 1
      return { items: [cursor ?? 0], next: (cursor ?? 0) + 1 }
    })) {
      break
    }
    expect(fetched).toBe(1)
  })

  it("yields nothing for an empty collection", async () => {
    const seen: number[][] = []
    for await (const page of pages<number, number>(async () => ({
      items: [],
      next: undefined,
    }))) {
      seen.push(page)
    }
    expect(seen).toEqual([])
  })
})

const redisUrl = process.env["TEST_REDIS_URL"]

describe.skipIf(!redisUrl)("scanKeys (Redis)", () => {
  it("finds every matching key across batches and nothing else", async () => {
    const { Redis } = await import("ioredis")
    const { scanKeys } = await import("../src/iteration/iterators.ts")
    const redis = new Redis(redisUrl ?? "redis://localhost:6379")
    const prefix = `scan-test:${Date.now()}:`

    try {
      const expected: string[] = []
      for (let index = 0; index < 250; index++) {
        expected.push(`${prefix}${index}`)
        await redis.set(`${prefix}${index}`, "1")
      }
      await redis.set(`other:${prefix}`, "1")

      const found = new Set<string>()
      for await (const batch of scanKeys(redis, `${prefix}*`, 50)) {
        for (const key of batch) found.add(key)
      }

      expect([...found].sort()).toEqual([...expected].sort())
      await redis.del(...expected, `other:${prefix}`)
    } finally {
      redis.disconnect()
    }
  })
})
