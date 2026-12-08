import { createHash } from "node:crypto"
import type { Redis } from "ioredis"
import { z } from "zod"
import {
  IdempotencyKeyReusedError,
  RequestInProgressError,
  ServiceUnavailableError,
} from "./errors.js"

// Idempotency for requests that create things. A client that never saw the
// response (timeout, dropped connection) repeats the request with the same
// Idempotency-Key; the server answers with the first result instead of doing
// the work twice. Same key + same request = the recorded response; same key +
// a different request = 422; same key while the first is still running = 409.

export type RecordedResponse = { status: number; body: unknown }

const entrySchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("in_progress"), fingerprint: z.string() }),
  z.object({
    state: z.literal("done"),
    fingerprint: z.string(),
    status: z.number().int(),
    body: z.unknown(),
  }),
])
export type IdempotencyEntry = z.infer<typeof entrySchema>

export interface IdempotencyStore {
  // Takes the key for this request and returns null, or returns the entry that
  // already holds it. Must be atomic: two requests never both get null.
  claim(
    key: string,
    entry: IdempotencyEntry,
    ttlSeconds: number
  ): Promise<IdempotencyEntry | null>
  save(key: string, entry: IdempotencyEntry, ttlSeconds: number): Promise<void>
  release(key: string): Promise<void>
}

type RedisCommands = Pick<Redis, "set" | "get" | "del">

// The parsed value, or undefined for text that is not JSON at all.
function parseJson(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text)
    return value
  } catch {
    return undefined
  }
}

// SET ... NX is the atomic claim. Entries expire on their own, so a request
// that dies while holding the key blocks retries for the lock time at most.
export class RedisIdempotencyStore implements IdempotencyStore {
  constructor(private readonly redis: RedisCommands) {}

  async claim(
    key: string,
    entry: IdempotencyEntry,
    ttlSeconds: number
  ): Promise<IdempotencyEntry | null> {
    // The key can expire between a failed SET NX and the GET; claim again.
    for (let attempt = 0; attempt < 3; attempt++) {
      const created = await this.redis.set(
        key,
        JSON.stringify(entry),
        "EX",
        ttlSeconds,
        "NX"
      )
      if (created === "OK") return null

      const raw = await this.redis.get(key)
      if (raw === null) continue

      const parsed = entrySchema.safeParse(parseJson(raw))
      if (parsed.success) return parsed.data
      // Not something this store wrote; refuse rather than overwrite it.
      throw new Error(`Unreadable idempotency entry at ${key}`)
    }
    throw new Error(`Could not claim idempotency key ${key}`)
  }

  async save(
    key: string,
    entry: IdempotencyEntry,
    ttlSeconds: number
  ): Promise<void> {
    await this.redis.set(key, JSON.stringify(entry), "EX", ttlSeconds)
  }

  async release(key: string): Promise<void> {
    await this.redis.del(key)
  }
}

// For tests and single-process use.
export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly entries = new Map<
    string,
    { entry: IdempotencyEntry; expiresAt: number }
  >()

  constructor(private readonly now: () => number = Date.now) {}

  claim(
    key: string,
    entry: IdempotencyEntry,
    ttlSeconds: number
  ): Promise<IdempotencyEntry | null> {
    const held = this.entries.get(key)
    if (held !== undefined && held.expiresAt > this.now()) {
      return Promise.resolve(held.entry)
    }
    this.write(key, entry, ttlSeconds)
    return Promise.resolve(null)
  }

  save(
    key: string,
    entry: IdempotencyEntry,
    ttlSeconds: number
  ): Promise<void> {
    this.write(key, entry, ttlSeconds)
    return Promise.resolve()
  }

  release(key: string): Promise<void> {
    this.entries.delete(key)
    return Promise.resolve()
  }

  private write(
    key: string,
    entry: IdempotencyEntry,
    ttlSeconds: number
  ): void {
    this.entries.set(key, {
      entry,
      expiresAt: this.now() + ttlSeconds * 1000,
    })
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

// JSON with object keys sorted, so the same request always hashes the same
// whatever order the client wrote its fields in.
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    isRecord(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        )
      : item
  )
}

export function fingerprintOf(input: unknown): string {
  return createHash("sha256").update(canonicalJson(input)).digest("hex")
}

export type IdempotentOptions = {
  store: IdempotencyStore
  // What the client sent in Idempotency-Key.
  key: string
  // Whose request this is and which operation it is for. Keys are only unique
  // within a scope, so one user's key can never collide with another's.
  scope: string
  // What the request asked for, after validation. A key reused for a different
  // request is refused instead of answered with an unrelated response.
  input: unknown
  // How long a request may run before another may take its key. Default 60.
  lockSeconds?: number
  // How long the response is kept for replay. Default 24 hours.
  retentionSeconds?: number
  // The store failed. The request is then refused (see below); the cause is
  // reported here.
  onStoreError?: (error: unknown) => void
}

export type IdempotentResult = RecordedResponse & { replayed: boolean }

const DEFAULT_LOCK_SECONDS = 60
const DEFAULT_RETENTION_SECONDS = 24 * 60 * 60

// Runs `work` once per key. If the store cannot be reached the request is
// refused with 503: the client asked for the guarantee, and doing the work
// without it could create the duplicate the key exists to prevent.
//
// Limit: the response is recorded after the work commits. If the process dies
// in between, the key frees after lockSeconds and a retry runs the work again.
export async function idempotently(
  options: IdempotentOptions,
  work: () => Promise<RecordedResponse>
): Promise<IdempotentResult> {
  const { store } = options
  const storeKey = `idem:${options.scope}:${options.key}`
  const fingerprint = fingerprintOf(options.input)
  const lockSeconds = options.lockSeconds ?? DEFAULT_LOCK_SECONDS
  const retentionSeconds = options.retentionSeconds ?? DEFAULT_RETENTION_SECONDS

  let existing: IdempotencyEntry | null
  try {
    existing = await store.claim(
      storeKey,
      { state: "in_progress", fingerprint },
      lockSeconds
    )
  } catch (error) {
    options.onStoreError?.(error)
    throw new ServiceUnavailableError(
      "The Idempotency-Key could not be checked. Please retry."
    )
  }

  if (existing !== null) {
    if (existing.fingerprint !== fingerprint) {
      throw new IdempotencyKeyReusedError()
    }
    if (existing.state === "in_progress") throw new RequestInProgressError()
    return { status: existing.status, body: existing.body, replayed: true }
  }

  let response: RecordedResponse
  try {
    response = await work()
  } catch (error) {
    // Nothing succeeded, so nothing is recorded: the client may retry.
    await store.release(storeKey).catch((releaseError: unknown) => {
      options.onStoreError?.(releaseError)
    })
    throw error
  }

  try {
    await store.save(
      storeKey,
      { state: "done", fingerprint, ...response },
      retentionSeconds
    )
  } catch (error) {
    // The work is done and the client gets its answer; only the replay is lost.
    options.onStoreError?.(error)
  }
  return { ...response, replayed: false }
}
