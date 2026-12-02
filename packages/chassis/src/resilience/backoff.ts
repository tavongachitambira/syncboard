// Strategy: how long to wait before retry number `attempt` (1 = the first
// retry). Swappable without touching the retry loop.
export interface BackoffStrategy {
  delayMs(attempt: number): number
}

export class FixedBackoff implements BackoffStrategy {
  constructor(private readonly ms: number) {}

  delayMs(): number {
    return this.ms
  }
}

export type Jitter = "none" | "full" | "equal"

export type ExponentialBackoffOptions = {
  baseMs: number
  maxMs: number
  factor?: number
  // "full" spreads retries uniformly over [0, delay] so a crowd of clients that
  // failed together does not retry together (thundering herd).
  jitter?: Jitter
  random?: () => number
}

export class ExponentialBackoff implements BackoffStrategy {
  private readonly factor: number
  private readonly jitter: Jitter
  private readonly random: () => number

  constructor(private readonly options: ExponentialBackoffOptions) {
    this.factor = options.factor ?? 2
    this.jitter = options.jitter ?? "full"
    this.random = options.random ?? Math.random
  }

  delayMs(attempt: number): number {
    const exponential = Math.min(
      this.options.maxMs,
      this.options.baseMs * this.factor ** Math.max(0, attempt - 1)
    )
    switch (this.jitter) {
      case "none":
        return exponential
      case "full":
        return Math.floor(this.random() * exponential)
      case "equal":
        return Math.floor(exponential / 2 + (this.random() * exponential) / 2)
    }
  }
}
