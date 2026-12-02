import type { Redis } from "ioredis"
import { CircuitOpenError } from "../errors.ts"
import { LruMap } from "../hashing/lru.ts"
import { noopMetrics, type MetricsSink } from "../observability/metrics.ts"
import type { CircuitBreaker } from "../resilience/circuit-breaker.ts"

export type CacheEntry<T> = {
  value: T
  // Time left before the entry expires. Refresh-ahead uses it to reload
  // entries that are about to expire. Undefined when there is no expiry.
  remainingTtlMs: number | undefined
}

// Values must be JSON-serializable and not `undefined`; `null` is cacheable.
export interface Cache {
  get<T>(key: string): Promise<CacheEntry<T> | undefined>
  set(key: string, value: unknown, ttlSeconds: number): Promise<void>
  delete(...keys: string[]): Promise<void>
}

type StoredValue = { value: unknown; expiresAt: number }

export class InMemoryCache implements Cache {
  private readonly entries: LruMap<string, StoredValue>

  constructor(
    maxEntries = 10_000,
    private readonly now: () => number = Date.now
  ) {
    this.entries = new LruMap(maxEntries)
  }

  get<T>(key: string): Promise<CacheEntry<T> | undefined> {
    const stored = this.entries.get(key)
    if (stored === undefined) return Promise.resolve(undefined)

    const remainingTtlMs = stored.expiresAt - this.now()
    if (remainingTtlMs <= 0) {
      this.entries.delete(key)
      return Promise.resolve(undefined)
    }

    // Round-trip through JSON so callers get a copy, exactly as from Redis:
    // mutating a cached object must never change what the next reader sees.
    // The caller picks T for what it stored under this key.
    const copy = JSON.parse(JSON.stringify(stored.value)) as T
    return Promise.resolve({ value: copy, remainingTtlMs })
  }

  set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    this.entries.set(key, {
      value: JSON.parse(JSON.stringify(value)),
      expiresAt: this.now() + ttlSeconds * 1000,
    })
    return Promise.resolve()
  }

  delete(...keys: string[]): Promise<void> {
    for (const key of keys) this.entries.delete(key)
    return Promise.resolve()
  }
}

export class RedisCache implements Cache {
  constructor(
    private readonly redis: Redis,
    private readonly prefix = "cache:"
  ) {}

  async get<T>(key: string): Promise<CacheEntry<T> | undefined> {
    const redisKey = this.prefix + key
    const results = await this.redis
      .pipeline()
      .get(redisKey)
      .pttl(redisKey)
      .exec()

    const raw = results?.[0]?.[1]
    const pttl = results?.[1]?.[1]
    if (typeof raw !== "string") return undefined

    // Stored by set() below as { v }, typed by the caller who chose this key.
    const parsed = JSON.parse(raw) as { v: T }
    return {
      value: parsed.v,
      remainingTtlMs: typeof pttl === "number" && pttl >= 0 ? pttl : undefined,
    }
  }

  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    await this.redis.set(
      this.prefix + key,
      JSON.stringify({ v: value }),
      "PX",
      Math.max(1, Math.round(ttlSeconds * 1000))
    )
  }

  async delete(...keys: string[]): Promise<void> {
    if (keys.length === 0) return
    await this.redis.del(...keys.map((key) => this.prefix + key))
  }
}

// Decorator: records hit/miss rates, the numbers that tell you whether a cache
// is earning its keep.
export class MeteredCache implements Cache {
  constructor(
    private readonly inner: Cache,
    private readonly name: string,
    private readonly metrics: MetricsSink = noopMetrics
  ) {}

  async get<T>(key: string): Promise<CacheEntry<T> | undefined> {
    const entry = await this.inner.get<T>(key)
    this.metrics.count("cache_requests_total", {
      cache: this.name,
      result: entry === undefined ? "miss" : "hit",
    })
    return entry
  }

  set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    return this.inner.set(key, value, ttlSeconds)
  }

  delete(...keys: string[]): Promise<void> {
    return this.inner.delete(...keys)
  }
}

export type ResilientCacheOptions = {
  breaker: CircuitBreaker
  // Called for every swallowed failure (except fast rejections while the
  // circuit is open, which would only repeat the same message).
  onError?: (operation: string, error: unknown) => void
}

// Decorator: a cache is an optimisation, never a dependency. If Redis is slow
// or down, reads behave as misses and writes are dropped, so requests go to the
// source of truth instead of failing. A circuit breaker stops the doomed calls.
//
// Trade-off: a dropped delete() can leave a stale entry until its TTL expires,
// so entries need a TTL short enough to tolerate that.
export class ResilientCache implements Cache {
  constructor(
    private readonly inner: Cache,
    private readonly options: ResilientCacheOptions
  ) {}

  get<T>(key: string): Promise<CacheEntry<T> | undefined> {
    return this.guard("get", () => this.inner.get<T>(key), undefined)
  }

  set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    return this.guard(
      "set",
      () => this.inner.set(key, value, ttlSeconds),
      undefined
    )
  }

  delete(...keys: string[]): Promise<void> {
    return this.guard("delete", () => this.inner.delete(...keys), undefined)
  }

  private async guard<T>(
    operation: string,
    call: () => Promise<T>,
    fallback: T
  ): Promise<T> {
    try {
      return await this.options.breaker.execute(call)
    } catch (error) {
      if (!(error instanceof CircuitOpenError)) {
        this.options.onError?.(operation, error)
      }
      return fallback
    }
  }
}
