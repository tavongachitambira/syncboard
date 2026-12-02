import type { Cache } from "./cache.ts"
import { CacheAside, type CacheStrategy } from "./strategies.ts"

type AsyncFunction = (...args: never[]) => Promise<unknown>

type AsyncMethodsOf<T> = {
  [K in keyof T as T[K] extends AsyncFunction ? K : never]: T[K]
}

export type ReadRule<F extends AsyncFunction> = {
  key: (...args: Parameters<F>) => string
  ttlSeconds: number
  strategy?: CacheStrategy
}

export type WriteRule<F extends AsyncFunction> = {
  // Cache keys this write makes stale.
  invalidates: (...args: Parameters<F>) => string[]
}

export type CachingRules<T> = {
  reads?: {
    [K in keyof AsyncMethodsOf<T>]?: ReadRule<
      AsyncMethodsOf<T>[K] & AsyncFunction
    >
  }
  writes?: {
    [K in keyof AsyncMethodsOf<T>]?: WriteRule<
      AsyncMethodsOf<T>[K] & AsyncFunction
    >
  }
}

// Proxy: stands in for a service object and answers the configured read methods
// from the cache, invalidating on the configured write methods. The service
// itself does not know it is cached, and neither do its callers: the proxy has
// the same type as the target.
export function createCachingProxy<T extends object>(
  target: T,
  cache: Cache,
  rules: CachingRules<T>,
  defaultStrategy: CacheStrategy = new CacheAside()
): T {
  const reads: Record<string, ReadRule<AsyncFunction> | undefined> = {
    ...rules.reads,
  }
  const writes: Record<string, WriteRule<AsyncFunction> | undefined> = {
    ...rules.writes,
  }

  return new Proxy(target, {
    get(object, property, receiver) {
      const original: unknown = Reflect.get(object, property, receiver)
      if (typeof property !== "string" || typeof original !== "function") {
        return original
      }

      const read = reads[property]
      if (read !== undefined) {
        const strategy = read.strategy ?? defaultStrategy
        return (...args: never[]): Promise<unknown> =>
          strategy.read({
            cache,
            key: read.key(...args),
            ttlSeconds: read.ttlSeconds,
            load: () => Reflect.apply(original, object, args),
          })
      }

      const write = writes[property]
      if (write !== undefined) {
        return async (...args: never[]): Promise<unknown> => {
          const result: unknown = await Reflect.apply(original, object, args)
          await cache.delete(...write.invalidates(...args))
          return result
        }
      }

      return (...args: unknown[]): unknown =>
        Reflect.apply(original, object, args)
    },
  })
}
