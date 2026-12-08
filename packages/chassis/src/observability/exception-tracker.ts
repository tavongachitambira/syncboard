import { createHash } from "node:crypto"
import type { Logger } from "pino"
import { noopMetrics, type MetricsSink } from "./metrics.ts"

export type ExceptionContext = Record<string, unknown>

// Exception tracking: one place every unexpected failure is reported through,
// so swapping the destination (a Sentry client, a webhook) is a change to one
// class and not a hunt through every catch block.
export interface ExceptionTracker {
  // Returns the fingerprint that groups this error with its repeats.
  capture(error: unknown, context?: ExceptionContext): string
}

// Groups by error type and the top of the stack, ignoring the message, which
// usually embeds ids that would make every occurrence look unique.
export function fingerprintOf(error: unknown): string {
  const type = error instanceof Error ? error.name : typeof error
  const frame =
    error instanceof Error
      ? (error.stack
          ?.split("\n")
          .find((line) => line.trim().startsWith("at ")) ?? "")
      : String(error)
  return createHash("sha1")
    .update(`${type}|${frame.trim()}`)
    .digest("hex")
    .slice(0, 12)
}

// Default destination: a structured error log carrying the fingerprint, which
// a log aggregator can group and alert on, plus a counter.
export class LogExceptionTracker implements ExceptionTracker {
  constructor(
    private readonly logger: Logger,
    private readonly metrics: MetricsSink = noopMetrics
  ) {}

  capture(error: unknown, context: ExceptionContext = {}): string {
    const fingerprint = fingerprintOf(error)
    this.logger.error({ error, fingerprint, ...context }, "exception captured")
    this.metrics.count("exceptions_total", {
      type: error instanceof Error ? error.name : "unknown",
    })
    return fingerprint
  }
}
