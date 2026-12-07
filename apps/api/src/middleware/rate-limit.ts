import type { NextFunction, Request, RequestHandler, Response } from "express"
import type {
  InfrastructureFactory,
  RateLimitConfig,
  RateLimitStrategy,
} from "@workspace/chassis"
import { RateLimitError } from "../lib/errors.js"
import { infrastructure } from "../lib/infrastructure.js"
import { metrics } from "../lib/metrics.js"

// Applies a rate-limit strategy to a request key. The middleware does not know
// which algorithm is behind the strategy (fixed window, sliding window, token
// bucket); the algorithm is chosen where the limiter is built. `onLimited` runs
// for every refused request, so a limiter can be counted.
export function limitBy(
  strategy: RateLimitStrategy,
  keyOf: (req: Request) => string,
  onLimited?: () => void
): RequestHandler {
  return async (
    req: Request,
    _res: Response,
    next: NextFunction
  ): Promise<void> => {
    const decision = await strategy.consume(keyOf(req))
    if (!decision.allowed) {
      onLimited?.()
      throw new RateLimitError(decision.retryAfterSeconds)
    }
    next()
  }
}

// Fixed-window counter per client IP (ADR-06). Redis state, one atomic script
// per request; keys look like rl:{name}:{ip}.
export function rateLimit(
  options: {
    name: string
    limit: number
    windowSeconds: number
  },
  factory: InfrastructureFactory = infrastructure
): RequestHandler {
  const config: RateLimitConfig = {
    kind: "fixed-window",
    limit: options.limit,
    windowSeconds: options.windowSeconds,
  }
  return limitBy(
    factory.createRateLimiter(config, options.name),
    (req) => req.ip ?? "unknown",
    () => metrics.count("rate_limited_total", { limiter: options.name })
  )
}
