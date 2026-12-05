import type { NextFunction, Request, Response } from "express"
import {
  BackpressureError,
  CircuitOpenError,
  TimeoutError,
} from "@workspace/chassis"
import { ErrorCode } from "@workspace/shared"
import { AppError, NotFoundError, retryAfterOf } from "../lib/errors.js"
import { exceptionTracker } from "../lib/exception-tracker.js"

export function notFoundHandler(): never {
  throw new NotFoundError("Route")
}

// What the client is told about a failure.
export type HttpFailure = {
  status: number
  code: string
  message: string
  details?: Record<string, string>
  retryAfterSeconds?: number
}

// Chain of Responsibility: each translator either recognises an error and
// turns it into an HTTP failure, or passes it on. The first match wins, and an
// error nobody recognises is a 500 that gets reported. A new kind of failure is
// one new link, not another branch in a growing if/else.
export interface ErrorTranslator {
  translate(error: unknown): HttpFailure | null
}

class AppErrorTranslator implements ErrorTranslator {
  translate(error: unknown): HttpFailure | null {
    if (!(error instanceof AppError)) return null
    const retryAfterSeconds = retryAfterOf(error)
    return {
      status: error.statusCode,
      code: error.code,
      message: error.message,
      ...(error.details !== undefined && { details: error.details }),
      ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
    }
  }
}

// body-parser reports problems with the request body through errors that carry
// one of these `type`s. They are the client's fault, so they must not fall
// through to the 500 branch (an oversized body used to log "Unhandled error").
const BODY_ERRORS: Record<string, { status: number; message: string }> = {
  "entity.parse.failed": { status: 400, message: "Malformed JSON." },
  "entity.too.large": { status: 413, message: "Request body is too large." },
  "encoding.unsupported": {
    status: 415,
    message: "Unsupported content encoding.",
  },
  "charset.unsupported": { status: 415, message: "Unsupported charset." },
}

class BodyParserErrorTranslator implements ErrorTranslator {
  translate(error: unknown): HttpFailure | null {
    if (typeof error !== "object" || error === null || !("type" in error)) {
      return null
    }
    const known =
      typeof error.type === "string" ? BODY_ERRORS[error.type] : undefined
    if (known === undefined) return null
    return {
      status: known.status,
      code: ErrorCode.VALIDATION_ERROR,
      message: "Validation failed.",
      details: { body: known.message },
    }
  }
}

// The process refused the work to protect itself.
class BackpressureTranslator implements ErrorTranslator {
  translate(error: unknown): HttpFailure | null {
    if (!(error instanceof BackpressureError)) return null
    return {
      status: 503,
      code: ErrorCode.SERVICE_UNAVAILABLE,
      message: "The server is busy. Please try again shortly.",
      retryAfterSeconds: error.retryAfterSeconds,
    }
  }
}

// A dependency's circuit is open: fail fast with a hint of when to come back.
class CircuitOpenTranslator implements ErrorTranslator {
  translate(error: unknown): HttpFailure | null {
    if (!(error instanceof CircuitOpenError)) return null
    return {
      status: 503,
      code: ErrorCode.SERVICE_UNAVAILABLE,
      message: "A dependency is temporarily unavailable. Please try again.",
      retryAfterSeconds: Math.max(1, Math.ceil(error.retryAfterMs / 1000)),
    }
  }
}

class TimeoutTranslator implements ErrorTranslator {
  translate(error: unknown): HttpFailure | null {
    if (!(error instanceof TimeoutError)) return null
    return {
      status: 503,
      code: ErrorCode.SERVICE_UNAVAILABLE,
      message: "The request took too long. Please try again.",
      retryAfterSeconds: 1,
    }
  }
}

export const defaultTranslators: readonly ErrorTranslator[] = [
  new AppErrorTranslator(),
  new BodyParserErrorTranslator(),
  new BackpressureTranslator(),
  new CircuitOpenTranslator(),
  new TimeoutTranslator(),
]

export function translateError(
  error: unknown,
  translators: readonly ErrorTranslator[] = defaultTranslators
): HttpFailure | null {
  for (const translator of translators) {
    const failure = translator.translate(error)
    if (failure !== null) return failure
  }
  return null
}

export function errorHandler(
  error: unknown,
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // Once a response has started we can no longer send a JSON error; let
  // Express close the connection instead of throwing ERR_HTTP_HEADERS_SENT.
  if (res.headersSent) {
    next(error)
    return
  }

  const failure = translateError(error)

  if (failure !== null) {
    if (failure.retryAfterSeconds !== undefined) {
      res.setHeader("Retry-After", String(failure.retryAfterSeconds))
    }
    res.status(failure.status).json({
      success: false,
      error: {
        code: failure.code,
        message: failure.message,
        ...(failure.details ? { details: failure.details } : {}),
      },
    })
    return
  }

  exceptionTracker.capture(error, { method: req.method, path: req.path })

  res.status(500).json({
    success: false,
    error: {
      code: ErrorCode.INTERNAL_ERROR,
      message: "An unexpected error occurred.",
    },
  })
}
