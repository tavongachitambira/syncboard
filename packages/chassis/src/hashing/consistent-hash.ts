// 32-bit FNV-1a followed by a murmur-style finalizer. Not cryptographic; it only
// needs to spread keys evenly and give the same answer on every process.
export function hash32(input: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  hash ^= hash >>> 16
  hash = Math.imul(hash, 0x85ebca6b)
  hash ^= hash >>> 13
  hash = Math.imul(hash, 0xc2b2ae35)
  hash ^= hash >>> 16
  return hash >>> 0
}

type RingPoint = { position: number; node: string }

// Consistent hash ring. Each node owns many virtual points on the ring, a key
// belongs to the first point at or after its hash, and adding or removing a
// node only moves the keys next to that node's points. Used to pin an
// organization to one read replica so its reads stay on a warm cache, without
// reshuffling everyone when a replica joins or leaves.
export class ConsistentHashRing {
  private points: RingPoint[] = []
  private readonly nodes = new Set<string>()

  constructor(
    nodes: readonly string[] = [],
    private readonly virtualNodes = 128
  ) {
    for (const node of nodes) this.add(node)
  }

  get size(): number {
    return this.nodes.size
  }

  add(node: string): void {
    if (this.nodes.has(node)) return
    this.nodes.add(node)
    for (let index = 0; index < this.virtualNodes; index++) {
      this.points.push({ position: hash32(`${node}#${index}`), node })
    }
    this.points.sort((a, b) => a.position - b.position)
  }

  remove(node: string): void {
    if (!this.nodes.delete(node)) return
    this.points = this.points.filter((point) => point.node !== node)
  }

  // The node that owns `key`, or undefined for an empty ring.
  get(key: string): string | undefined {
    return this.getN(key, 1)[0]
  }

  // The first `count` distinct nodes clockwise from `key`: the owner followed
  // by the nodes to fall back to, in a stable order.
  getN(key: string, count: number): string[] {
    if (this.points.length === 0) return []
    const wanted = Math.min(count, this.nodes.size)
    const start = this.firstIndexAtOrAfter(hash32(key))
    const found: string[] = []

    for (
      let step = 0;
      step < this.points.length && found.length < wanted;
      step++
    ) {
      const point = this.points[(start + step) % this.points.length]
      if (point !== undefined && !found.includes(point.node)) {
        found.push(point.node)
      }
    }
    return found
  }

  private firstIndexAtOrAfter(position: number): number {
    let low = 0
    let high = this.points.length
    while (low < high) {
      const middle = (low + high) >>> 1
      const point = this.points[middle]
      if (point !== undefined && point.position < position) low = middle + 1
      else high = middle
    }
    return low % this.points.length
  }
}
