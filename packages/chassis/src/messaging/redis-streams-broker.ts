import type { Redis } from "ioredis"
import { ExponentialBackoff } from "../resilience/backoff.ts"
import { withRetry } from "../resilience/retry.ts"
import type {
  BrokerMessage,
  MessageBroker,
  MessageHandler,
  PublishOptions,
  SubscribeOptions,
  Subscription,
} from "./broker.ts"

type StreamEntry = { id: string; fields: Record<string, string> }

// ioredis returns stream entries as nested arrays:
//   [[id, [field, value, field, value, ...]], ...]
function parseEntries(reply: unknown): StreamEntry[] {
  if (!Array.isArray(reply)) return []

  const entries: StreamEntry[] = []
  for (const item of reply) {
    if (!Array.isArray(item)) continue
    const [id, flat] = item
    if (typeof id !== "string" || !Array.isArray(flat)) continue

    const fields: Record<string, string> = {}
    for (let index = 0; index + 1 < flat.length; index += 2) {
      const name: unknown = flat[index]
      const value: unknown = flat[index + 1]
      if (typeof name === "string" && typeof value === "string") {
        fields[name] = value
      }
    }
    entries.push({ id, fields })
  }
  return entries
}

// XREADGROUP replies [[streamName, entries]] or null when the block times out.
function parseReadReply(reply: unknown): StreamEntry[] {
  if (!Array.isArray(reply)) return []
  const first: unknown = reply[0]
  if (!Array.isArray(first)) return []
  return parseEntries(first[1])
}

type PendingInfo = { id: string; deliveries: number }

// XPENDING (extended form) replies [[id, consumer, idleMs, deliveries], ...].
function parsePending(reply: unknown): PendingInfo[] {
  if (!Array.isArray(reply)) return []
  const pending: PendingInfo[] = []
  for (const item of reply) {
    if (!Array.isArray(item)) continue
    const [id, , , deliveries] = item
    if (typeof id === "string" && typeof deliveries === "number") {
      pending.push({ id, deliveries })
    }
  }
  return pending
}

// XINFO GROUPS replies one flat [field, value, ...] array per group.
function parseGroupBacklogs(reply: unknown): number[] {
  if (!Array.isArray(reply)) return []
  const backlogs: number[] = []
  for (const group of reply) {
    if (!Array.isArray(group)) continue
    const fields = new Map<string, unknown>()
    for (let index = 0; index + 1 < group.length; index += 2) {
      const name: unknown = group[index]
      if (typeof name === "string") fields.set(name, group[index + 1])
    }
    const pending = fields.get("pending")
    // Redis reports a null lag when it cannot compute it (entries were trimmed
    // or deleted ahead of the group); count that as nothing undelivered rather
    // than inventing a number.
    const lag = fields.get("lag")
    backlogs.push(
      (typeof pending === "number" ? pending : 0) +
        (typeof lag === "number" ? lag : 0)
    )
  }
  return backlogs
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

// Adapter: presents Redis Streams (XADD, consumer groups, XACK, XCLAIM) as the
// MessageBroker port. The stream is a durable log; a consumer group tracks what
// each group has acknowledged, so a crashed consumer's work is picked up again.
export class RedisStreamsBroker implements MessageBroker {
  private readonly subscriptions = new Set<Subscription>()

  // `redis` runs the short commands. Each subscription duplicates it, because
  // a blocking XREADGROUP occupies its connection.
  constructor(private readonly redis: Redis) {}

  async publish(
    stream: string,
    fields: Record<string, string>,
    options: PublishOptions = {}
  ): Promise<string> {
    const flat = Object.entries(fields).flat()
    const reply =
      options.maxLength === undefined
        ? await this.redis.call("XADD", stream, "*", ...flat)
        : await this.redis.call(
            "XADD",
            stream,
            "MAXLEN",
            "~",
            options.maxLength,
            "*",
            ...flat
          )
    if (typeof reply !== "string") throw new Error("Unexpected XADD reply")
    return reply
  }

  length(stream: string): Promise<number> {
    return this.redis.xlen(stream)
  }

  async backlog(stream: string): Promise<number> {
    try {
      return Math.max(
        0,
        ...parseGroupBacklogs(await this.redis.call("XINFO", "GROUPS", stream))
      )
    } catch (error) {
      // No stream yet means nothing is waiting.
      if (error instanceof Error && error.message.includes("no such key")) {
        return 0
      }
      throw error
    }
  }

  async subscribe(
    options: SubscribeOptions,
    handler: MessageHandler
  ): Promise<Subscription> {
    const consumer = new StreamConsumer(this.redis, options, handler)
    await consumer.start()

    const subscription: Subscription = {
      stop: async () => {
        this.subscriptions.delete(subscription)
        await consumer.stop()
      },
    }
    this.subscriptions.add(subscription)
    return subscription
  }

  async close(): Promise<void> {
    await Promise.all([...this.subscriptions].map((s) => s.stop()))
  }
}

class StreamConsumer {
  private readonly blocking: Redis
  private stopped = false
  private loop: Promise<void> | undefined
  private lastClaimAt = 0

  constructor(
    private readonly redis: Redis,
    private readonly options: SubscribeOptions,
    private readonly handler: MessageHandler
  ) {
    this.blocking = redis.duplicate({
      lazyConnect: false,
      maxRetriesPerRequest: null,
    })
  }

  async start(): Promise<void> {
    await this.ensureGroup()
    this.loop = this.run()
  }

  async stop(): Promise<void> {
    this.stopped = true
    // Closing the connection is what interrupts a blocked XREADGROUP.
    this.blocking.disconnect()
    await this.loop
  }

  private async ensureGroup(): Promise<void> {
    try {
      await this.redis.call(
        "XGROUP",
        "CREATE",
        this.options.stream,
        this.options.group,
        // "0": a group created after events were published still receives them.
        this.options.startFrom === "latest" ? "$" : "0",
        "MKSTREAM"
      )
    } catch (error) {
      if (!(error instanceof Error && error.message.includes("BUSYGROUP"))) {
        throw error
      }
    }
  }

  private async run(): Promise<void> {
    const { stream, group, consumer } = this.options
    const batchSize = this.options.batchSize ?? 10
    const blockMs = this.options.blockMs ?? 2_000

    while (!this.stopped) {
      try {
        await this.reclaimIfDue()

        const reply = await this.blocking.call(
          "XREADGROUP",
          "GROUP",
          group,
          consumer,
          "COUNT",
          batchSize,
          "BLOCK",
          blockMs,
          "STREAMS",
          stream,
          ">"
        )
        for (const entry of parseReadReply(reply)) {
          if (this.stopped) break
          await this.process(entry, 1)
        }
      } catch (error) {
        if (this.stopped) return
        this.options.onError?.(error)
        if (error instanceof Error && error.message.includes("NOGROUP")) {
          await this.ensureGroup().catch((e: unknown) =>
            this.options.onError?.(e)
          )
        }
        // Don't spin on a persistent failure (Redis down, reconnecting).
        await sleep(500)
      }
    }
  }

  // Handles one message: a few in-process attempts, then acknowledge on success.
  // On failure the message stays pending and is redelivered by reclaim().
  private async process(entry: StreamEntry, deliveries: number): Promise<void> {
    const message: BrokerMessage = {
      id: entry.id,
      stream: this.options.stream,
      fields: entry.fields,
      deliveries,
    }

    try {
      await withRetry(() => this.handler(message), {
        attempts: this.options.attempts ?? 3,
        backoff: new ExponentialBackoff({ baseMs: 50, maxMs: 1_000 }),
      })
      await this.redis.xack(this.options.stream, this.options.group, entry.id)
    } catch (error) {
      this.options.onError?.(error, message)
    }
  }

  // Finds messages that have been pending too long (their consumer died, or
  // every attempt failed) and either redelivers them or dead-letters them.
  private async reclaimIfDue(): Promise<void> {
    const intervalMs = this.options.claimIntervalMs ?? 5_000
    if (Date.now() - this.lastClaimAt < intervalMs) return
    this.lastClaimAt = Date.now()

    const { stream, group, consumer } = this.options
    const idleMs = this.options.claimIdleMs ?? 30_000
    const maxDeliveries = this.options.maxDeliveries ?? 5

    const pending = parsePending(
      await this.redis.call(
        "XPENDING",
        stream,
        group,
        "IDLE",
        idleMs,
        "-",
        "+",
        50
      )
    )
    if (pending.length === 0) return

    const poisoned = pending.filter((item) => item.deliveries >= maxDeliveries)
    for (const item of poisoned) await this.deadLetter(item)

    const retryable = pending.filter((item) => item.deliveries < maxDeliveries)
    if (retryable.length === 0) return

    // XCLAIM bumps the delivery counter and returns the entries.
    const claimed = parseEntries(
      await this.redis.call(
        "XCLAIM",
        stream,
        group,
        consumer,
        idleMs,
        ...retryable.map((item) => item.id)
      )
    )
    for (const entry of claimed) {
      const info = retryable.find((item) => item.id === entry.id)
      await this.process(entry, (info?.deliveries ?? 1) + 1)
    }
  }

  private async deadLetter(item: PendingInfo): Promise<void> {
    const { stream, group } = this.options
    const [entry] = parseEntries(
      await this.redis.call("XRANGE", stream, item.id, item.id)
    )

    if (entry !== undefined && this.options.deadLetterStream !== undefined) {
      await this.redis.call(
        "XADD",
        this.options.deadLetterStream,
        "*",
        "originalId",
        entry.id,
        "group",
        group,
        "deliveries",
        String(item.deliveries),
        ...Object.entries(entry.fields).flat()
      )
    }
    // Acknowledge so the group moves on; the dead-letter stream keeps a copy.
    await this.redis.xack(stream, group, item.id)
    this.options.onError?.(
      new Error(
        `Message ${item.id} dead-lettered after ${item.deliveries} deliveries`
      )
    )
  }
}
