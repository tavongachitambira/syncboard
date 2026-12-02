import { AsyncLocalStorage } from "node:async_hooks"
import { randomBytes, randomUUID } from "node:crypto"

// Request-scoped state carried through async calls without threading it through
// every function signature. It is what makes a log line, an outbox row and a
// consumer's work traceable back to the request that started them.

export type Consistency = "strong" | "eventual"

export type RequestContext = {
  requestId: string
  // W3C Trace Context: one trace id for the whole flow, a new span id per hop.
  traceId: string
  spanId: string
  userId?: string
  organizationId?: string
  // "strong" pins reads to the primary database (read-your-writes);
  // "eventual" lets them use a replica.
  consistency: Consistency
}

const storage = new AsyncLocalStorage<RequestContext>()

export function runWithContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn)
}

export function getContext(): RequestContext | undefined {
  return storage.getStore()
}

// Adds what only becomes known later in the request (the caller, once
// authenticated). Mutates the store so work already awaiting sees it.
export function annotateContext(
  patch: Partial<Pick<RequestContext, "userId" | "organizationId">>
): void {
  const store = storage.getStore()
  if (store !== undefined) Object.assign(store, patch)
}

const TRACEPARENT =
  /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/
const ZERO_TRACE_ID = "0".repeat(32)
const ZERO_SPAN_ID = "0".repeat(16)
const REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/

export type TraceParent = { traceId: string; parentSpanId: string }

// Returns null for anything that is not a valid traceparent, so a malformed or
// hostile header starts a fresh trace instead of poisoning the logs.
export function parseTraceparent(
  value: string | null | undefined
): TraceParent | null {
  if (typeof value !== "string") return null
  const match = TRACEPARENT.exec(value.trim().toLowerCase())
  if (match === null) return null
  const [, version, traceId, parentSpanId] = match
  if (traceId === undefined || parentSpanId === undefined) return null
  if (version === "ff") return null
  if (traceId === ZERO_TRACE_ID || parentSpanId === ZERO_SPAN_ID) return null
  return { traceId, parentSpanId }
}

export function formatTraceparent(
  context: Pick<RequestContext, "traceId" | "spanId">
): string {
  return `00-${context.traceId}-${context.spanId}-01`
}

export type ContextInput = {
  traceparent?: string | null
  requestId?: string | null
  consistency?: Consistency
}

// Continues the incoming trace (new span, same trace id) or starts one.
export function createContext(input: ContextInput = {}): RequestContext {
  const parent = parseTraceparent(input.traceparent)
  const requestId =
    typeof input.requestId === "string" && REQUEST_ID.test(input.requestId)
      ? input.requestId
      : randomUUID()

  return {
    requestId,
    traceId: parent?.traceId ?? randomBytes(16).toString("hex"),
    spanId: randomBytes(8).toString("hex"),
    consistency: input.consistency ?? "eventual",
  }
}

// The traceparent to attach to anything that leaves this process (outbox rows,
// outgoing HTTP calls) so the next hop continues the same trace.
export function currentTraceparent(): string | null {
  const store = storage.getStore()
  return store === undefined ? null : formatTraceparent(store)
}
