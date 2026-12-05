import type { NextFunction, Request, Response } from "express"
import {
  createContext,
  runWithContext,
  type Consistency,
  type RequestContext,
} from "@workspace/chassis"

const CONTEXT_KEY = "requestContext"

// Starts the request's context: its id (X-Request-ID, echoed back), its trace
// (W3C traceparent, continued from the caller when valid) and the consistency
// the caller asked for. Everything downstream, from log lines to outbox rows,
// reads it from there instead of having it passed around.
export function requestContext(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const consistency: Consistency =
    req.get("x-consistency")?.trim().toLowerCase() === "strong"
      ? "strong"
      : "eventual"

  const context = createContext({
    traceparent: req.get("traceparent"),
    requestId: req.get("x-request-id"),
    consistency,
  })

  res.locals[CONTEXT_KEY] = context
  res.setHeader("X-Request-ID", context.requestId)
  runWithContext(context, next)
}

// Node does not carry AsyncLocalStorage context into callbacks fired by
// events that began earlier, and the body parsers continue the chain from
// exactly such a callback. This puts the request's context back for the
// handlers that follow them.
export function reenterContext(
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  const context: unknown = res.locals[CONTEXT_KEY]
  if (isRequestContext(context)) {
    runWithContext(context, next)
    return
  }
  next()
}

function isRequestContext(value: unknown): value is RequestContext {
  return (
    typeof value === "object" &&
    value !== null &&
    "requestId" in value &&
    "traceId" in value
  )
}
