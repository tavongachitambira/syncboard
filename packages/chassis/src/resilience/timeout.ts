import { TimeoutError } from "../errors.ts"

// Rejects with TimeoutError if `work` has not settled in `ms`. The underlying
// work is not cancelled (JavaScript cannot), the caller just stops waiting.
export async function withTimeout<T>(
  work: Promise<T> | (() => Promise<T>),
  ms: number,
  operation = "operation"
): Promise<T> {
  const promise = typeof work === "function" ? work() : work
  let timer: NodeJS.Timeout | undefined

  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(operation, ms)), ms)
  })

  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}
