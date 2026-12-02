// Least-recently-used map with a hard size cap. A Map iterates in insertion
// order, so re-inserting on access keeps the least recently used key first.
export class LruMap<K, V> {
  private readonly entries = new Map<K, V>()

  constructor(private readonly maxSize: number) {
    if (maxSize < 1) throw new RangeError("maxSize must be at least 1")
  }

  get size(): number {
    return this.entries.size
  }

  get(key: K): V | undefined {
    const value = this.entries.get(key)
    if (value === undefined) return undefined
    this.entries.delete(key)
    this.entries.set(key, value)
    return value
  }

  peek(key: K): V | undefined {
    return this.entries.get(key)
  }

  set(key: K, value: V): void {
    this.entries.delete(key)
    this.entries.set(key, value)
    if (this.entries.size > this.maxSize) {
      const oldest = this.entries.keys().next()
      if (!oldest.done) this.entries.delete(oldest.value)
    }
  }

  delete(key: K): boolean {
    return this.entries.delete(key)
  }

  clear(): void {
    this.entries.clear()
  }
}
