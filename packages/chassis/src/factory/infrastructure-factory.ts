import type { Redis } from "ioredis"
import { InMemoryCache, RedisCache, type Cache } from "../cache/cache.ts"
import { InMemoryBroker } from "../messaging/in-memory-broker.ts"
import type { MessageBroker } from "../messaging/broker.ts"
import { RedisStreamsBroker } from "../messaging/redis-streams-broker.ts"
import {
  InMemoryRateLimitStrategy,
  createRedisRateLimiter,
  type RateLimitConfig,
  type RateLimitStrategy,
} from "../rate-limit/strategies.ts"
import {
  InMemoryServiceRegistry,
  RedisServiceRegistry,
  type RedisRegistryOptions,
  type ServiceRegistry,
} from "../registry/service-registry.ts"

// Abstract Factory: one interface that creates a whole family of related
// infrastructure parts (broker, cache, rate limiter, registry). A concrete
// factory guarantees the parts belong together, and the application is wired
// against this interface only, so switching from Redis to in-memory (tests,
// local runs) swaps the entire family in one place.
export interface InfrastructureFactory {
  readonly kind: "redis" | "in-memory"
  createBroker(): MessageBroker
  createCache(namespace: string): Cache
  createRateLimiter(config: RateLimitConfig, name: string): RateLimitStrategy
  createServiceRegistry(): ServiceRegistry
}

export type RedisFactoryOptions = {
  // Where events, queues, tokens and counters live. Must not evict keys.
  redis: Redis
  // Where caches live. May be a separate instance with an eviction policy
  // (allkeys-lru), which is safe for cached data but not for streams.
  cacheRedis?: Redis
  // Heartbeat settings and the handler for a heartbeat that failed.
  registry?: RedisRegistryOptions
}

export class RedisInfrastructureFactory implements InfrastructureFactory {
  readonly kind = "redis"

  constructor(private readonly options: RedisFactoryOptions) {}

  createBroker(): MessageBroker {
    return new RedisStreamsBroker(this.options.redis)
  }

  createCache(namespace: string): Cache {
    return new RedisCache(
      this.options.cacheRedis ?? this.options.redis,
      `cache:${namespace}:`
    )
  }

  createRateLimiter(config: RateLimitConfig, name: string): RateLimitStrategy {
    return createRedisRateLimiter(this.options.redis, config, `rl:${name}:`)
  }

  createServiceRegistry(): ServiceRegistry {
    return new RedisServiceRegistry(this.options.redis, this.options.registry)
  }
}

export class InMemoryInfrastructureFactory implements InfrastructureFactory {
  readonly kind = "in-memory"

  createBroker(): MessageBroker {
    return new InMemoryBroker()
  }

  createCache(_namespace?: string): Cache {
    return new InMemoryCache()
  }

  createRateLimiter(
    config: RateLimitConfig,
    _name?: string
  ): RateLimitStrategy {
    return new InMemoryRateLimitStrategy(config)
  }

  createServiceRegistry(): ServiceRegistry {
    return new InMemoryServiceRegistry()
  }
}
