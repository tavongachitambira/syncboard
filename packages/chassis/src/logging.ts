import { hostname } from "node:os"
import pino, { type LoggerOptions } from "pino"
import { getContext } from "./context.ts"

export type LoggerConfig = {
  level: string
  service: string
  version: string
  environment: string
}

// Options rather than a logger: pino resolves a `transport` target relative to
// the file that creates the logger, so each app builds its own (and adds
// pino-pretty in development) from these shared options.
//
// Every line is structured JSON carrying the service identity and, inside a
// request, the correlation ids. That is what a log aggregator indexes on.
export function loggerOptions(config: LoggerConfig): LoggerOptions {
  return {
    level: config.level,
    base: {
      pid: process.pid,
      hostname: hostname(),
      service: config.service,
      version: config.version,
      environment: config.environment,
    },
    // The codebase logs errors as { error }, but pino only serializes the
    // `err` key by default, so an Error under `error` was written as {}.
    serializers: { error: pino.stdSerializers.err },
    redact: ["req.headers.cookie", "req.headers.authorization"],
    mixin: () => {
      const context = getContext()
      if (context === undefined) return {}
      return {
        requestId: context.requestId,
        traceId: context.traceId,
        spanId: context.spanId,
        ...(context.userId !== undefined && { userId: context.userId }),
        ...(context.organizationId !== undefined && {
          organizationId: context.organizationId,
        }),
      }
    },
  }
}
