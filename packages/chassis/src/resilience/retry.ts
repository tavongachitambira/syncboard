import { ExponentialBackoff, type BackoffStrategy } from "./backoff.ts"

export type RetryOptions = {
  // Total tries including the first one.
  attempts: number
  backoff?: BackoffStrategy
  // Return false for errors that retrying cannot fix (validation, 4xx).
  retryIf?: (error: unknown, attempt: number) => boolean
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void
  sleep?: (ms: number) => Promise<void>
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

const defaultBackoff = new ExponentialBackoff({ baseMs: 50, maxMs: 2_000 })

// Runs `fn`, retrying failures with the given backoff strategy.
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions
): Promise<T> {
  const backoff = options.backoff ?? defaultBackoff
  const sleep = options.sleep ?? defaultSleep
  const attempts = Math.max(1, options.attempts)

  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt)
    } catch (error) {
      const retryable = options.retryIf?.(error, attempt) ?? true
      if (attempt >= attempts || !retryable) throw error

      const delayMs = backoff.delayMs(attempt)
      options.onRetry?.(error, attempt, delayMs)
      await sleep(delayMs)
    }
  }
}

// Decorator form: the same function, now retried.
export function retrying<Args extends unknown[], Result>(
  fn: (...args: Args) => Promise<Result>,
  options: RetryOptions
): (...args: Args) => Promise<Result> {
  return (...args) => withRetry(() => fn(...args), options)
}
