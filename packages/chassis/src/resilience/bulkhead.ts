import { BackpressureError } from "../errors.ts"

export type BulkheadOptions = {
  name: string
  maxConcurrent: number
  // Callers allowed to wait for a slot. 0 rejects immediately when full.
  maxQueue?: number
  retryAfterSeconds?: number
}

// Back pressure: a hard cap on concurrent work. Past the cap (and its small
// queue) new work is refused immediately, so a burst turns into fast 503s
// instead of unbounded memory growth and ever-longer latency for everyone.
export class Bulkhead {
  private active = 0
  private readonly waiters: Array<() => void> = []

  constructor(private readonly options: BulkheadOptions) {}

  get inFlight(): number {
    return this.active
  }

  get queued(): number {
    return this.waiters.length
  }

  // Resolves with a release function; call it exactly once.
  async acquire(): Promise<() => void> {
    if (this.active < this.options.maxConcurrent) {
      this.active += 1
      return this.releaser()
    }

    if (this.waiters.length >= (this.options.maxQueue ?? 0)) {
      throw new BackpressureError(
        `${this.options.name} is at capacity`,
        this.options.retryAfterSeconds ?? 1
      )
    }

    await new Promise<void>((resolve) => this.waiters.push(resolve))
    // The slot was handed over by release(); `active` was kept as is.
    return this.releaser()
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const release = await this.acquire()
    try {
      return await fn()
    } finally {
      release()
    }
  }

  private releaser(): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      const next = this.waiters.shift()
      if (next === undefined) this.active -= 1
      else next()
    }
  }
}
