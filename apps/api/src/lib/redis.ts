import { scanKeys } from "@workspace/chassis"
import { Redis } from "ioredis"
import { REFRESH_TOKEN_TTL_SECONDS } from "@workspace/shared"
import { env } from "../env.js"
import { logger } from "./logger.js"

// Events, queues, refresh tokens and rate-limit counters. Must not evict keys.
export const redis = new Redis(env.REDIS_URL, {
  lazyConnect: true,
  maxRetriesPerRequest: 3,
})

redis.on("error", (error: Error) => {
  logger.error({ error }, "Redis error")
})

// Caches only. A separate instance can use an eviction policy; without
// CACHE_REDIS_URL caches share the primary connection. When separate, commands
// fail immediately while it is down (no offline queue) so a cache outage costs
// a cache miss, not a stalled request.
export const cacheRedis =
  env.CACHE_REDIS_URL === undefined
    ? redis
    : new Redis(env.CACHE_REDIS_URL, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
      })

if (cacheRedis !== redis) {
  cacheRedis.on("error", (error: Error) => {
    logger.warn({ error }, "Cache Redis error")
  })
}

// BullMQ workers block on their connection, so it must retry forever instead
// of failing commands after a few attempts. Created when the job runner starts,
// never at import time.
export function createQueueConnection(): Redis {
  const connection = redis.duplicate({
    maxRetriesPerRequest: null,
    lazyConnect: false,
  })
  connection.on("error", (error: Error) => {
    logger.error({ error }, "Queue Redis error")
  })
  return connection
}

// Registry of live refresh tokens (ADR-02, ADR-06).
// Key: refresh:{userId}:{jti}   Value: sha256(rawRefreshToken)
const key = (userId: string, jti: string): string => `refresh:${userId}:${jti}`

export const refreshTokens = {
  async set(userId: string, jti: string, tokenHash: string): Promise<void> {
    await redis.set(
      key(userId, jti),
      tokenHash,
      "EX",
      REFRESH_TOKEN_TTL_SECONDS
    )
  },

  // Reads and deletes in one atomic step, so a token can be redeemed once.
  consume(userId: string, jti: string): Promise<string | null> {
    return redis.getdel(key(userId, jti))
  },

  async delete(userId: string, jti: string): Promise<void> {
    await redis.del(key(userId, jti))
  },

  // Reuse detection: revoke every refresh token this user holds.
  async deleteAll(userId: string): Promise<void> {
    for await (const keys of scanKeys(redis, `refresh:${userId}:*`)) {
      await redis.del(...keys)
    }
  },
}
