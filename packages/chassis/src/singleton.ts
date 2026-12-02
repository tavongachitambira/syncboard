export type Singleton<T> = {
  (): T
  // Drops the instance so the next call builds a fresh one (tests).
  reset(): void
}

// Singleton: one lazily created, shared instance per factory. Construction is
// deferred until first use so importing a module never opens a connection.
export function lazySingleton<T>(factory: () => T): Singleton<T> {
  let instance: { value: T } | undefined

  const get = (): T => {
    instance ??= { value: factory() }
    return instance.value
  }

  return Object.assign(get, {
    reset: (): void => {
      instance = undefined
    },
  })
}
