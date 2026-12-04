import { randomUUID } from "node:crypto"
import { Redis } from "ioredis"
import { afterAll, describe, expect, it, vi } from "vitest"
import {
  InMemoryBroker,
  RedisStreamsBroker,
  type BrokerMessage,
  type MessageBroker,
} from "../src/index.ts"

const redisUrl = process.env["TEST_REDIS_URL"]

type Harness = {
  name: string
  broker: MessageBroker
  settle: () => Promise<void>
  entries: (stream: string) => Promise<Array<Record<string, string>>>
}

const redis =
  redisUrl === undefined || redisUrl === "" ? undefined : new Redis(redisUrl)
const memory = new InMemoryBroker()
const streams: string[] = []

const harnesses: Harness[] = [
  {
    name: "in-memory",
    broker: memory,
    settle: () => memory.idle(),
    entries: (stream) =>
      Promise.resolve(memory.entries(stream).map((entry) => entry.fields)),
  },
]

if (redis !== undefined) {
  const broker = new RedisStreamsBroker(redis)
  harnesses.push({
    name: "redis-streams",
    broker,
    settle: () => new Promise((resolve) => setTimeout(resolve, 50)),
    entries: async (stream) => {
      const rows = (await redis.xrange(stream, "-", "+")) as Array<
        [string, string[]]
      >
      return rows.map(([, flat]) => {
        const fields: Record<string, string> = {}
        for (let i = 0; i + 1 < flat.length; i += 2) {
          fields[flat[i] ?? ""] = flat[i + 1] ?? ""
        }
        return fields
      })
    },
  })
}

afterAll(async () => {
  for (const harness of harnesses) await harness.broker.close()
  if (redis !== undefined) {
    if (streams.length > 0) await redis.del(...streams)
    await redis.quit()
  }
})

function names(): { stream: string; dlq: string; group: string } {
  const id = randomUUID()
  const stream = `test:stream:${id}`
  const dlq = `${stream}:dlq`
  streams.push(stream, dlq)
  return { stream, dlq, group: `group-${id}` }
}

const fast = {
  blockMs: 100,
  claimIdleMs: 60,
  claimIntervalMs: 40,
  attempts: 1,
}

describe.each(harnesses)("$name broker contract", (harness) => {
  const { broker } = harness

  it("delivers published messages to a consumer group in order", async () => {
    const { stream, group } = names()
    const seen: string[] = []
    await broker.subscribe(
      { stream, group, consumer: "c1", ...fast },
      (message) => {
        seen.push(message.fields["n"] ?? "")
        return Promise.resolve()
      }
    )

    for (const n of ["1", "2", "3"]) await broker.publish(stream, { n })
    await vi.waitFor(() => expect(seen).toEqual(["1", "2", "3"]), {
      timeout: 5_000,
    })
  })

  it("gives every group its own copy but each message to one consumer per group", async () => {
    const { stream, group } = names()
    const groupA: string[] = []
    const groupB: string[] = []
    const handlerFor =
      (sink: string[]) =>
      (message: BrokerMessage): Promise<void> => {
        sink.push(message.fields["n"] ?? "")
        return Promise.resolve()
      }

    await broker.subscribe(
      { stream, group: `${group}-a`, consumer: "a1", ...fast },
      handlerFor(groupA)
    )
    await broker.subscribe(
      { stream, group: `${group}-a`, consumer: "a2", ...fast },
      handlerFor(groupA)
    )
    await broker.subscribe(
      { stream, group: `${group}-b`, consumer: "b1", ...fast },
      handlerFor(groupB)
    )

    for (let n = 0; n < 6; n++) await broker.publish(stream, { n: String(n) })

    await vi.waitFor(
      () => {
        expect([...groupB].sort()).toEqual(["0", "1", "2", "3", "4", "5"])
        expect([...groupA].sort()).toEqual(["0", "1", "2", "3", "4", "5"])
      },
      { timeout: 5_000 }
    )
  })

  it("a group created after publishing still receives earlier messages", async () => {
    const { stream, group } = names()
    await broker.publish(stream, { n: "early" })

    const seen: string[] = []
    await broker.subscribe(
      { stream, group, consumer: "late", ...fast },
      (m) => {
        seen.push(m.fields["n"] ?? "")
        return Promise.resolve()
      }
    )
    await vi.waitFor(() => expect(seen).toEqual(["early"]), { timeout: 5_000 })
  })

  it("redelivers a message whose handler failed (at-least-once)", async () => {
    const { stream, group } = names()
    let calls = 0
    const deliveries: number[] = []
    await broker.subscribe(
      { stream, group, consumer: "c1", ...fast, maxDeliveries: 10 },
      (message) => {
        calls += 1
        deliveries.push(message.deliveries)
        return calls < 3
          ? Promise.reject(new Error("transient"))
          : Promise.resolve()
      }
    )

    await broker.publish(stream, { n: "1" })
    await vi.waitFor(() => expect(calls).toBe(3), { timeout: 8_000 })
    await harness.settle()
    expect(Math.max(...deliveries)).toBeGreaterThanOrEqual(2)
  })

  it("dead-letters a poison message and keeps processing the ones behind it", async () => {
    const { stream, dlq, group } = names()
    const processed: string[] = []
    await broker.subscribe(
      {
        stream,
        group,
        consumer: "c1",
        ...fast,
        maxDeliveries: 3,
        deadLetterStream: dlq,
        onError: () => undefined,
      },
      (message) => {
        if (message.fields["poison"] === "1") {
          return Promise.reject(new Error("cannot process"))
        }
        processed.push(message.fields["n"] ?? "")
        return Promise.resolve()
      }
    )

    await broker.publish(stream, { poison: "1", n: "bad" })
    await broker.publish(stream, { n: "good" })

    await vi.waitFor(
      async () => {
        expect(processed).toEqual(["good"])
        const dead = await harness.entries(dlq)
        expect(dead).toHaveLength(1)
        expect(dead[0]).toMatchObject({ poison: "1", group })
      },
      { timeout: 10_000 }
    )
  })

  it("reports the stream length", async () => {
    const { stream } = names()
    expect(await broker.length(stream)).toBe(0)
    await broker.publish(stream, { n: "1" })
    await broker.publish(stream, { n: "2" })
    expect(await broker.length(stream)).toBe(2)
  })

  it("measures backlog as what the slowest group has not finished, not as stream size", async () => {
    const { stream, group } = names()
    expect(await broker.backlog(stream)).toBe(0)

    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    await broker.subscribe(
      { stream, group, consumer: "slow", ...fast },
      () => gate
    )

    for (const n of ["1", "2", "3"]) await broker.publish(stream, { n })
    // Let the consumer pick the first one up; its handler stays blocked.
    await new Promise((resolve) => setTimeout(resolve, 150))
    // Three entries are waiting behind (or inside) the blocked handler.
    expect(await broker.backlog(stream)).toBe(3)

    release()
    await vi.waitFor(async () => expect(await broker.backlog(stream)).toBe(0), {
      timeout: 5_000,
    })
    // Acknowledged entries stay in the stream, so length no longer matches.
    expect(await broker.length(stream)).toBe(3)
  })

  it("a group that starts from latest skips what was published before it existed", async () => {
    const { stream, group } = names()
    await broker.publish(stream, { n: "old" })

    const seen: string[] = []
    await broker.subscribe(
      { stream, group, consumer: "live", startFrom: "latest", ...fast },
      (m) => {
        seen.push(m.fields["n"] ?? "")
        return Promise.resolve()
      }
    )
    await broker.publish(stream, { n: "new" })
    await vi.waitFor(() => expect(seen).toEqual(["new"]), { timeout: 5_000 })
  })
})

describe.skipIf(redis === undefined)("Redis Streams specifics", () => {
  it("hands a dead consumer's unacknowledged message to a surviving one", async () => {
    if (redis === undefined) return
    const broker = new RedisStreamsBroker(redis)
    const { stream, group } = names()

    // Consumer A takes the message and "crashes" (fails every time, no ack).
    const crashed = await broker.subscribe(
      {
        stream,
        group,
        consumer: "a",
        ...fast,
        maxDeliveries: 10,
        onError: () => undefined,
      },
      () => Promise.reject(new Error("crashed"))
    )
    await broker.publish(stream, { n: "orphan" })
    await vi.waitFor(async () => {
      const pending = (await redis.xpending(stream, group)) as unknown[]
      expect(pending[0]).toBe(1)
    })
    await crashed.stop()

    const rescued: BrokerMessage[] = []
    await broker.subscribe(
      { stream, group, consumer: "b", ...fast },
      (message) => {
        rescued.push(message)
        return Promise.resolve()
      }
    )

    await vi.waitFor(() => expect(rescued).toHaveLength(1), { timeout: 5_000 })
    expect(rescued[0]?.fields["n"]).toBe("orphan")
    expect(rescued[0]?.deliveries).toBeGreaterThanOrEqual(2)
    await broker.close()
  })

  it("caps stream growth with an approximate MAXLEN", async () => {
    if (redis === undefined) return
    const broker = new RedisStreamsBroker(redis)
    const { stream } = names()
    for (let n = 0; n < 600; n++) {
      await broker.publish(stream, { n: String(n) }, { maxLength: 100 })
    }
    // "~" trims in whole internal nodes, so it is a bound, not an exact size.
    expect(await broker.length(stream)).toBeLessThan(300)
  })
})
