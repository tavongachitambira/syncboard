import type { NextFunction, Request, RequestHandler, Response } from "express"
import type {
  MetricsSink,
  RateLimitDecision,
  RateLimitStrategy,
} from "@workspace/chassis"
import { ACCESS_TOKEN_COOKIE } from "@workspace/shared"
import { RateLimitError } from "../lib/errors.js"

export type CallerRateLimitOptions = {
  // Authenticated callers: one budget per user, across all their devices.
  user: RateLimitStrategy
  // Everyone else: one budget per client address.
  anonymous: RateLimitStrategy
  // The user behind the request's access token, or undefined. Only used to
  // pick a budget; authentication itself happens later and stays strict.
  identify: (token: string) => Promise<string | undefined>
  metrics: MetricsSink
  onError?: (error: unknown) => void
}

// The documented API limit (API-design.md): 500 requests per minute per
// authenticated user. Requests without a usable token are limited per IP.
//
// The limiter is infrastructure, not a gate: if the limit store is down the
// request is let through rather than turning a Redis outage into an API outage.
export function callerRateLimit(
  options: CallerRateLimitOptions
): RequestHandler {
  return async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    let limiter: "user" | "anonymous"
    let decision: RateLimitDecision

    try {
      const token: unknown = req.cookies?.[ACCESS_TOKEN_COOKIE]
      const userId =
        typeof token === "string" && token.length > 0
          ? await options.identify(token)
          : undefined

      if (userId === undefined) {
        limiter = "anonymous"
        decision = await options.anonymous.consume(`ip:${req.ip ?? "unknown"}`)
      } else {
        limiter = "user"
        decision = await options.user.consume(`user:${userId}`)
      }
    } catch (error) {
      options.metrics.count("rate_limiter_errors_total")
      options.onError?.(error)
      next()
      return
    }

    res.setHeader("RateLimit-Limit", String(decision.limit))
    res.setHeader("RateLimit-Remaining", String(decision.remaining))

    if (!decision.allowed) {
      options.metrics.count("rate_limited_total", { limiter })
      throw new RateLimitError(decision.retryAfterSeconds)
    }
    next()
  }
}
