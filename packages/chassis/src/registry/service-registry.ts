import type { Redis } from "ioredis"
import { z } from "zod"

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/

export const serviceInstanceSchema = z.object({
  name: z.string().regex(NAME),
  instanceId: z.string().min(1).max(128),
  version: z.string().max(64),
  startedAt: z.iso.datetime(),
  url: z.string().max(512).optional(),
})
export type ServiceInstance = z.infer<typeof serviceInstanceSchema>

// Service registry: instances announce themselves and are looked up by name,
// instead of every peer being configured with every address.
export interface ServiceRegistry {
  // Self-registration: the instance registers itself and keeps renewing.
  register(instance: ServiceInstance): Promise<void>
  deregister(): Promise<void>
  // Client-side discovery: the live instances of a service.
  discover(name: string): Promise<ServiceInstance[]>
}

export type RedisRegistryOptions = {
  ttlSeconds?: number
  heartbeatMs?: number
  onError?: (error: unknown) => void
}

// Registrations are keys with a TTL that the instance renews while it is
// alive. A crashed instance cannot deregister, so its key simply expires.
export class RedisServiceRegistry implements ServiceRegistry {
  private current: ServiceInstance | undefined
  private timer: NodeJS.Timeout | undefined
  private readonly ttlSeconds: number
  private readonly heartbeatMs: number

  constructor(
    private readonly redis: Redis,
    private readonly options: RedisRegistryOptions = {}
  ) {
    this.ttlSeconds = options.ttlSeconds ?? 15
    this.heartbeatMs = options.heartbeatMs ?? 5_000
  }

  async register(instance: ServiceInstance): Promise<void> {
    this.current = serviceInstanceSchema.parse(instance)
    await this.heartbeat()

    this.timer = setInterval(() => {
      this.heartbeat().catch((error: unknown) => this.options.onError?.(error))
    }, this.heartbeatMs)
    this.timer.unref()
  }

  async deregister(): Promise<void> {
    clearInterval(this.timer)
    this.timer = undefined
    if (this.current !== undefined) {
      await this.redis.del(this.keyOf(this.current))
      this.current = undefined
    }
  }

  async discover(name: string): Promise<ServiceInstance[]> {
    if (!NAME.test(name)) return []

    const keys: string[] = []
    let cursor = "0"
    do {
      const [next, batch] = await this.redis.scan(
        cursor,
        "MATCH",
        `registry:${name}:*`,
        "COUNT",
        100
      )
      keys.push(...batch)
      cursor = next
    } while (cursor !== "0")

    if (keys.length === 0) return []

    const instances: ServiceInstance[] = []
    for (const raw of await this.redis.mget(keys)) {
      if (raw === null) continue
      try {
        instances.push(serviceInstanceSchema.parse(JSON.parse(raw)))
      } catch {
        // Not something this registry wrote; it is not a service instance.
      }
    }
    return instances
  }

  private async heartbeat(): Promise<void> {
    if (this.current === undefined) return
    await this.redis.set(
      this.keyOf(this.current),
      JSON.stringify(this.current),
      "EX",
      this.ttlSeconds
    )
  }

  private keyOf(instance: ServiceInstance): string {
    return `registry:${instance.name}:${instance.instanceId}`
  }
}

export class InMemoryServiceRegistry implements ServiceRegistry {
  private static readonly shared = new Map<string, ServiceInstance>()
  private current: ServiceInstance | undefined

  register(instance: ServiceInstance): Promise<void> {
    this.current = serviceInstanceSchema.parse(instance)
    InMemoryServiceRegistry.shared.set(
      `${instance.name}:${instance.instanceId}`,
      this.current
    )
    return Promise.resolve()
  }

  deregister(): Promise<void> {
    if (this.current !== undefined) {
      InMemoryServiceRegistry.shared.delete(
        `${this.current.name}:${this.current.instanceId}`
      )
    }
    return Promise.resolve()
  }

  discover(name: string): Promise<ServiceInstance[]> {
    return Promise.resolve(
      [...InMemoryServiceRegistry.shared.values()].filter(
        (instance) => instance.name === name
      )
    )
  }
}
