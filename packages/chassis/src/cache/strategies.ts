import type { Cache } from "./cache.ts"

export type ReadRequest<T> = {
  cache: Cache
  key: string
  ttlSeconds: number
  // Loads the value from the source of truth.
  load: () => Promise<T>
}

export type WriteRequest<T> = {
  cache: Cache
  key: string
  ttlSeconds: number
  value: T
  // Writes the value to the source of truth.
  persist: (value: T) => Promise<void>
}

// Strategy: how a cache and its source of truth are kept in step. The four
// classic policies are interchangeable behind this one interface.
export interface CacheStrategy {
  readonly name: string
  read<T>(request: ReadRequest<T>): Promise<T>
  write<T>(request: WriteRequest<T>): Promise<void>
}

// Concurrent callers asking for the same missing key share one load instead of
// each hitting the database (cache stampede).
export class SingleFlight {
  private readonly inFlight = new Map<string, Promise<unknown>>()

  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key)
    if (existing !== undefined) {
      // Only run() writes this map, and a key is always run with one result
      // type, so the stored promise has the type the caller asked for.
      return existing as Promise<T>
    }

    const promise = work().finally(() => this.inFlight.delete(key))
    this.inFlight.set(key, promise)
    return promise
  }
}

// Cache-aside (lazy loading): the application checks the cache, loads from the
// source on a miss, and fills the cache. Writes go to the source and drop the
// cached copy. Only what is read gets cached; the first read after a change
// pays the full price.
export class CacheAside implements CacheStrategy {
  readonly name: string = "cache-aside"
  protected readonly flight = new SingleFlight()

  async read<T>({ cache, key, ttlSeconds, load }: ReadRequest<T>): Promise<T> {
    const hit = await cache.get<T>(key)
    if (hit !== undefined) return hit.value

    return this.flight.run(key, async () => {
      const value = await load()
      await cache.set(key, value, ttlSeconds)
      return value
    })
  }

  async write<T>({
    cache,
    key,
    value,
    persist,
  }: WriteRequest<T>): Promise<void> {
    await persist(value)
    await cache.delete(key)
  }
}

// Write-through: every write goes to the cache and the source together, so
// reads right after a write are warm and consistent. The price is write latency
// and caching data that may never be read again.
export class WriteThrough extends CacheAside {
  override readonly name: string = "write-through"

  override async write<T>({
    cache,
    key,
    ttlSeconds,
    value,
    persist,
  }: WriteRequest<T>): Promise<void> {
    await persist(value)
    await cache.set(key, value, ttlSeconds)
  }
}

export type RefreshAheadOptions = {
  // Reload in the background once less than this fraction of the TTL is left.
  refreshBelowFraction?: number
  onRefreshError?: (key: string, error: unknown) => void
}

// Refresh-ahead: a hot entry is reloaded shortly before it expires, so readers
// never wait on a miss for data that is read constantly. The reload is
// background work; the caller gets the current value immediately.
export class RefreshAhead extends WriteThrough {
  override readonly name: string = "refresh-ahead"
  private readonly threshold: number

  constructor(private readonly options: RefreshAheadOptions = {}) {
    super()
    this.threshold = options.refreshBelowFraction ?? 0.25
  }

  override async read<T>(request: ReadRequest<T>): Promise<T> {
    const { cache, key, ttlSeconds, load } = request
    const hit = await cache.get<T>(key)

    if (hit === undefined) return super.read(request)

    const expiresSoon =
      hit.remainingTtlMs !== undefined &&
      hit.remainingTtlMs < ttlSeconds * 1000 * this.threshold

    if (expiresSoon) {
      this.flight
        .run(key, async () => {
          const fresh = await load()
          await cache.set(key, fresh, ttlSeconds)
          return fresh
        })
        .catch((error: unknown) => this.options.onRefreshError?.(key, error))
    }
    return hit.value
  }
}

export type WriteBehindOptions = {
  flushIntervalMs?: number
  // When this many distinct keys are waiting, writers flush synchronously
  // instead of growing the buffer (back pressure).
  maxBuffered?: number
  maxAttempts?: number
  onDeadLetter?: (key: string, error: unknown) => void
  onFlushError?: (key: string, error: unknown) => void
}

type Buffered = {
  persist: () => Promise<void>
  attempts: number
}

// Write-behind (write-back): writes land in the cache at once and reach the
// source later, in batches, with repeated writes to one key coalesced into the
// last one. It absorbs bursts and cuts write load, at a real cost: anything
// still buffered is lost if the process dies. Use it only for data that can
// tolerate that (counters, last-seen timestamps), never for business records.
export class WriteBehind extends CacheAside {
  override readonly name: string = "write-behind"

  private readonly buffer = new Map<string, Buffered>()
  private timer: NodeJS.Timeout | undefined
  private flushing: Promise<void> | undefined

  constructor(private readonly options: WriteBehindOptions = {}) {
    super()
  }

  get pending(): number {
    return this.buffer.size
  }

  override async write<T>({
    cache,
    key,
    ttlSeconds,
    value,
    persist,
  }: WriteRequest<T>): Promise<void> {
    await cache.set(key, value, ttlSeconds)
    this.buffer.set(key, { persist: () => persist(value), attempts: 0 })

    if (this.buffer.size >= (this.options.maxBuffered ?? 1_000)) {
      await this.flush()
    } else {
      this.schedule()
    }
  }

  // Writes everything buffered to the source. Concurrent callers share one run.
  flush(): Promise<void> {
    this.flushing ??= this.drain().finally(() => {
      this.flushing = undefined
    })
    return this.flushing
  }

  // Flushes what is left. Call during shutdown.
  async stop(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    await this.flush()
  }

  private schedule(): void {
    if (this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.flush()
    }, this.options.flushIntervalMs ?? 1_000)
    this.timer.unref()
  }

  private async drain(): Promise<void> {
    const batch = [...this.buffer.entries()]
    this.buffer.clear()

    for (const [key, item] of batch) {
      try {
        await item.persist()
      } catch (error) {
        item.attempts += 1
        if (item.attempts >= (this.options.maxAttempts ?? 5)) {
          this.options.onDeadLetter?.(key, error)
        } else {
          this.options.onFlushError?.(key, error)
          // A newer write to the same key already replaced this one.
          if (!this.buffer.has(key)) this.buffer.set(key, item)
          this.schedule()
        }
      }
    }
  }
}
