import { createHash, randomUUID } from "node:crypto"
import type { Redis } from "ioredis"

export type RateLimitDecision = {
  allowed: boolean
  limit: number
  remaining: number
  // How long until a rejected caller may try again.
  retryAfterSeconds: number
}

// Strategy: the algorithm that decides whether a caller is over its limit. The
// middleware that applies a limiter does not care which algorithm is behind it.
export interface RateLimitStrategy {
  readonly name: string
  consume(key: string, cost?: number): Promise<RateLimitDecision>
}

// Runs a Lua script by hash (EVALSHA) so the script text is not sent on every
// call, falling back to EVAL, which also loads it, when the server has not
// seen it yet (first call, restart, SCRIPT FLUSH).
class LuaScript {
  private readonly sha: string

  constructor(private readonly source: string) {
    this.sha = createHash("sha1").update(source).digest("hex")
  }

  async run(
    redis: Redis,
    keys: string[],
    args: Array<string | number>
  ): Promise<unknown> {
    try {
      return await redis.evalsha(this.sha, keys.length, ...keys, ...args)
    } catch (error) {
      if (!(error instanceof Error && error.message.includes("NOSCRIPT"))) {
        throw error
      }
      return redis.eval(this.source, keys.length, ...keys, ...args)
    }
  }
}

function decision(
  reply: unknown,
  limit: number,
  fromReply: (values: number[]) => Omit<RateLimitDecision, "limit">
): RateLimitDecision {
  if (
    !Array.isArray(reply) ||
    !reply.every((item) => typeof item === "number")
  ) {
    throw new Error("Unexpected reply from the rate limit script")
  }
  return { limit, ...fromReply(reply) }
}

// INCR and EXPIRE run as one script so they are atomic. Issued separately there
// is a gap: if the window ends between them, INCR recreates the key with no
// expiry and that caller stays blocked forever. The PTTL check also repairs a
// counter that already lost its expiry.
const FIXED_WINDOW = new LuaScript(`
local count = redis.call("INCRBY", KEYS[1], ARGV[2])
local ttl = redis.call("PTTL", KEYS[1])
if ttl < 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`)

export type WindowOptions = {
  limit: number
  windowSeconds: number
  prefix?: string
}

// Fixed window: one counter per window. Cheap and simple, but a caller can
// spend a full limit at the end of one window and again at the start of the
// next, so up to twice the limit can pass in a short burst.
export class FixedWindowStrategy implements RateLimitStrategy {
  readonly name = "fixed-window"

  constructor(
    private readonly redis: Redis,
    private readonly options: WindowOptions
  ) {}

  async consume(key: string, cost = 1): Promise<RateLimitDecision> {
    const { limit, windowSeconds } = this.options
    const reply = await FIXED_WINDOW.run(
      this.redis,
      [`${this.options.prefix ?? "rl:"}${key}`],
      [windowSeconds * 1000, cost]
    )
    return decision(reply, limit, ([count = 0, ttlMs = 0]) => ({
      allowed: count <= limit,
      remaining: Math.max(0, limit - count),
      retryAfterSeconds: Math.max(1, Math.ceil(ttlMs / 1000)),
    }))
  }
}

// Sliding window log: every accepted request is recorded with its timestamp and
// the window always covers exactly the last N seconds, so there is no boundary
// burst. It costs memory proportional to the limit per caller. Time comes from
// the Redis server so application clocks cannot disagree.
const SLIDING_WINDOW = new LuaScript(`
local t = redis.call("TIME")
local now = t[1] * 1000 + math.floor(t[2] / 1000)
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
redis.call("ZREMRANGEBYSCORE", KEYS[1], 0, now - window)
local count = redis.call("ZCARD", KEYS[1])
if count + cost > limit then
  local oldest = redis.call("ZRANGE", KEYS[1], 0, 0, "WITHSCORES")
  local retry = window
  if oldest[2] then retry = tonumber(oldest[2]) + window - now end
  return {0, math.max(0, limit - count), retry}
end
for i = 1, cost do
  redis.call("ZADD", KEYS[1], now, ARGV[4] .. ":" .. i)
end
redis.call("PEXPIRE", KEYS[1], window)
return {1, limit - count - cost, 0}
`)

export class SlidingWindowStrategy implements RateLimitStrategy {
  readonly name = "sliding-window"

  constructor(
    private readonly redis: Redis,
    private readonly options: WindowOptions
  ) {}

  async consume(key: string, cost = 1): Promise<RateLimitDecision> {
    const { limit, windowSeconds } = this.options
    const reply = await SLIDING_WINDOW.run(
      this.redis,
      [`${this.options.prefix ?? "rl:"}${key}`],
      [windowSeconds * 1000, limit, cost, randomUUID()]
    )
    return decision(
      reply,
      limit,
      ([allowed = 0, remaining = 0, retryMs = 0]) => ({
        allowed: allowed === 1,
        remaining,
        retryAfterSeconds:
          allowed === 1 ? 0 : Math.max(1, Math.ceil(retryMs / 1000)),
      })
    )
  }
}

// Token bucket: a bucket holds up to `capacity` tokens and refills at a steady
// rate; each request takes one. It allows short bursts up to the capacity while
// holding the long-run average to the refill rate, which is how most people
// expect an API limit to behave.
const TOKEN_BUCKET = new LuaScript(`
local t = redis.call("TIME")
local now = t[1] * 1000 + math.floor(t[2] / 1000)
local capacity = tonumber(ARGV[1])
local refillPerMs = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local state = redis.call("HMGET", KEYS[1], "tokens", "ts")
local tokens = tonumber(state[1])
local ts = tonumber(state[2])
if tokens == nil then
  tokens = capacity
  ts = now
end
tokens = math.min(capacity, tokens + math.max(0, now - ts) * refillPerMs)
local allowed = 0
local retry = 0
if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
else
  retry = math.ceil((cost - tokens) / refillPerMs)
end
redis.call("HSET", KEYS[1], "tokens", tokens, "ts", now)
redis.call("PEXPIRE", KEYS[1], math.ceil(capacity / refillPerMs) * 2)
return {allowed, math.floor(tokens), retry}
`)

export type TokenBucketOptions = {
  capacity: number
  refillPerSecond: number
  prefix?: string
}

export class TokenBucketStrategy implements RateLimitStrategy {
  readonly name = "token-bucket"

  constructor(
    private readonly redis: Redis,
    private readonly options: TokenBucketOptions
  ) {}

  async consume(key: string, cost = 1): Promise<RateLimitDecision> {
    const { capacity, refillPerSecond } = this.options
    const reply = await TOKEN_BUCKET.run(
      this.redis,
      [`${this.options.prefix ?? "rl:"}${key}`],
      [capacity, refillPerSecond / 1000, cost]
    )
    return decision(
      reply,
      capacity,
      ([allowed = 0, remaining = 0, retryMs = 0]) => ({
        allowed: allowed === 1,
        remaining,
        retryAfterSeconds:
          allowed === 1 ? 0 : Math.max(1, Math.ceil(retryMs / 1000)),
      })
    )
  }
}

export type RateLimitConfig =
  | ({ kind: "fixed-window" } & WindowOptions)
  | ({ kind: "sliding-window" } & WindowOptions)
  | ({ kind: "token-bucket" } & TokenBucketOptions)

// In-process implementations of the same three algorithms, for tests and for
// running without Redis. State is per process, so limits are not shared.
export class InMemoryRateLimitStrategy implements RateLimitStrategy {
  readonly name: string
  private readonly windows = new Map<
    string,
    { count: number; resetsAt: number }
  >()
  private readonly logs = new Map<string, number[]>()
  private readonly buckets = new Map<string, { tokens: number; at: number }>()

  constructor(
    private readonly config: RateLimitConfig,
    private readonly now: () => number = Date.now
  ) {
    this.name = config.kind
  }

  consume(key: string, cost = 1): Promise<RateLimitDecision> {
    switch (this.config.kind) {
      case "fixed-window":
        return Promise.resolve(this.fixed(this.config, key, cost))
      case "sliding-window":
        return Promise.resolve(this.sliding(this.config, key, cost))
      case "token-bucket":
        return Promise.resolve(this.bucket(this.config, key, cost))
    }
  }

  private fixed(
    options: WindowOptions,
    key: string,
    cost: number
  ): RateLimitDecision {
    const now = this.now()
    let window = this.windows.get(key)
    if (window === undefined || window.resetsAt <= now) {
      window = { count: 0, resetsAt: now + options.windowSeconds * 1000 }
      this.windows.set(key, window)
    }
    window.count += cost
    return {
      allowed: window.count <= options.limit,
      limit: options.limit,
      remaining: Math.max(0, options.limit - window.count),
      retryAfterSeconds: Math.max(1, Math.ceil((window.resetsAt - now) / 1000)),
    }
  }

  private sliding(
    options: WindowOptions,
    key: string,
    cost: number
  ): RateLimitDecision {
    const now = this.now()
    const windowMs = options.windowSeconds * 1000
    const log = (this.logs.get(key) ?? []).filter((at) => at > now - windowMs)

    if (log.length + cost > options.limit) {
      this.logs.set(key, log)
      const oldest = log[0] ?? now
      return {
        allowed: false,
        limit: options.limit,
        remaining: Math.max(0, options.limit - log.length),
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((oldest + windowMs - now) / 1000)
        ),
      }
    }

    for (let index = 0; index < cost; index++) log.push(now)
    this.logs.set(key, log)
    return {
      allowed: true,
      limit: options.limit,
      remaining: options.limit - log.length,
      retryAfterSeconds: 0,
    }
  }

  private bucket(
    options: TokenBucketOptions,
    key: string,
    cost: number
  ): RateLimitDecision {
    const now = this.now()
    const state = this.buckets.get(key) ?? { tokens: options.capacity, at: now }
    const refilled = Math.min(
      options.capacity,
      state.tokens + ((now - state.at) / 1000) * options.refillPerSecond
    )

    if (refilled >= cost) {
      this.buckets.set(key, { tokens: refilled - cost, at: now })
      return {
        allowed: true,
        limit: options.capacity,
        remaining: Math.floor(refilled - cost),
        retryAfterSeconds: 0,
      }
    }

    this.buckets.set(key, { tokens: refilled, at: now })
    return {
      allowed: false,
      limit: options.capacity,
      remaining: Math.floor(refilled),
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((cost - refilled) / options.refillPerSecond)
      ),
    }
  }
}

export function createRedisRateLimiter(
  redis: Redis,
  config: RateLimitConfig,
  prefix = "rl:"
): RateLimitStrategy {
  switch (config.kind) {
    case "fixed-window":
      return new FixedWindowStrategy(redis, { prefix, ...config })
    case "sliding-window":
      return new SlidingWindowStrategy(redis, { prefix, ...config })
    case "token-bucket":
      return new TokenBucketStrategy(redis, { prefix, ...config })
  }
}
