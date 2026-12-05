import {
  CircuitBreaker,
  MeteredCache,
  RedisInfrastructureFactory,
  ResilientCache,
  type Cache,
  type InfrastructureFactory,
} from "@workspace/chassis"
import { logger } from "./logger.js"
import { metrics } from "./metrics.js"
import { cacheRedis, redis } from "./redis.js"

// Abstract Factory: the broker, caches, rate limiters and service registry
// come from one factory, so the whole family is Redis-backed here and
// in-memory in tests by swapping this one object.
export const infrastructure: InfrastructureFactory =
  new RedisInfrastructureFactory({
    redis,
    ...(cacheRedis !== redis && { cacheRedis }),
    registry: {
      onError: (error) =>
        logger.warn({ error }, "service registry heartbeat failed"),
    },
  })

// One breaker for the cache backend: when it is down, every cache read is a
// miss and every write a no-op instead of an error.
const cacheBreaker = new CircuitBreaker({
  name: "cache",
  failureThreshold: 5,
  resetTimeoutMs: 15_000,
  metrics,
})

// Decorators: Redis -> metered (hit/miss) -> resilient (breaker, never throws).
export function createCache(
  namespace: string,
  factory: InfrastructureFactory = infrastructure
): Cache {
  return new ResilientCache(
    new MeteredCache(factory.createCache(namespace), namespace, metrics),
    {
      breaker: cacheBreaker,
      onError: (operation, error) =>
        logger.warn(
          { error, operation, cache: namespace },
          "cache unavailable"
        ),
    }
  )
}
