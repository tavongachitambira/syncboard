import type { Request, Response } from "express"
import { z } from "zod"
import {
  idempotently,
  RedisIdempotencyStore,
  type RecordedResponse,
} from "./idempotency.js"
import { logger } from "./logger.js"
import { parseInput } from "./validate.js"
import { redis } from "./redis.js"

const HEADER = "Idempotency-Key"

// Visible characters only, so a key is safe to log and to put in a Redis key.
const keySchema = z.object({
  [HEADER]: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[A-Za-z0-9._~:-]+$/, "Use letters, digits and . _ ~ : -"),
})

// Idempotency keys must survive an eviction policy, so they live on the primary
// Redis connection, not the cache one.
const store = new RedisIdempotencyStore(redis)

export function idempotencyKeyOf(req: Request): string | undefined {
  const header = req.header(HEADER)
  if (header === undefined) return undefined
  return parseInput(keySchema, { [HEADER]: header })[HEADER]
}

export type IdempotentRoute = {
  // "POST /incidents": which operation the key is for.
  operation: string
  // The validated request, fingerprinted to detect a key reused for another.
  input: unknown
}

// Sends the response of `work`. Without an Idempotency-Key it is simply run;
// with one, a repeat of the same request gets the first response again with
// Idempotent-Replayed: true.
export async function respondIdempotently(
  req: Request,
  res: Response,
  route: IdempotentRoute,
  work: () => Promise<RecordedResponse>
): Promise<void> {
  const key = idempotencyKeyOf(req)

  if (key === undefined) {
    const response = await work()
    res.status(response.status).json(response.body)
    return
  }

  const result = await idempotently(
    {
      store,
      key,
      scope: `${req.caller.organizationId}:${req.caller.sub}:${route.operation}`,
      input: route.input,
      onStoreError: (error) => {
        logger.error({ error, operation: route.operation }, "Idempotency store")
      },
    },
    work
  )

  if (result.replayed) res.setHeader("Idempotent-Replayed", "true")
  res.status(result.status).json(result.body)
}
