import {
  CircuitBreaker,
  ConsistentHashRing,
  getContext,
  noopMetrics,
  type MetricsSink,
} from "@workspace/chassis"
import { Prisma, type PrismaClient } from "@workspace/db"
import { env } from "../env.js"
import { logger } from "./logger.js"
import { metrics } from "./metrics.js"
import { createObservedClient, prisma } from "./prisma.js"

export type Replica = {
  name: string
  client: PrismaClient
  breaker: CircuitBreaker
}

// Strategy: which replica a read should try first, and where to go next.
export interface ReplicaSelectionStrategy {
  readonly name: string
  // Replica names in order of preference for this key.
  order(key: string): string[]
}

// Pins a key (an organization) to one replica so its reads stay on a warm
// cache there. When a replica leaves, only the keys it owned move.
export class ConsistentHashSelection implements ReplicaSelectionStrategy {
  readonly name = "consistent-hash"
  private readonly ring: ConsistentHashRing

  constructor(names: readonly string[]) {
    this.ring = new ConsistentHashRing(names)
  }

  order(key: string): string[] {
    return this.ring.getN(key, this.ring.size)
  }
}

// Spreads reads evenly, ignoring the key.
export class RoundRobinSelection implements ReplicaSelectionStrategy {
  readonly name = "round-robin"
  private next = 0

  constructor(private readonly names: readonly string[]) {}

  order(): string[] {
    if (this.names.length === 0) return []
    const start = this.next++ % this.names.length
    return [...this.names.slice(start), ...this.names.slice(0, start)]
  }
}

// Codes that mean the database could not be reached or did not answer in time,
// as opposed to the query itself being rejected.
const CONNECTIVITY_CODES = new Set([
  "P1001",
  "P1002",
  "P1008",
  "P1017",
  "P2024",
])

// A query-level error would fail the same way on the primary, so it is not a
// reason to fail over and must not count against the replica's circuit.
export function isQueryError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientValidationError) return true
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    !CONNECTIVITY_CODES.has(error.code)
  )
}

export function createReplica(
  name: string,
  client: PrismaClient,
  sink: MetricsSink = noopMetrics
): Replica {
  return {
    name,
    client,
    breaker: new CircuitBreaker({
      name: `db-${name}`,
      failureThreshold: 3,
      resetTimeoutMs: 10_000,
      isFailure: (error) => !isQueryError(error),
      metrics: sink,
    }),
  }
}

export type DatabaseOptions = {
  strategy?: ReplicaSelectionStrategy
  metrics?: MetricsSink
  onFallback?: (replica: string, error: unknown) => void
}

// Read replicas behind one handle. Writes use `primary`. Reads that tolerate a
// little staleness go through read(): they run on a replica chosen by the
// strategy and fall back to the next replica, then to the primary, when a
// replica is down or slow. A request that needs its own writes (the caller sent
// `X-Consistency: strong`, or the code uses `primary` directly) is never sent
// to a replica.
export class Database {
  private readonly replicas: Map<string, Replica>
  private readonly strategy: ReplicaSelectionStrategy
  private readonly sink: MetricsSink

  constructor(
    readonly primary: PrismaClient,
    replicas: readonly Replica[] = [],
    private readonly options: DatabaseOptions = {}
  ) {
    this.replicas = new Map(replicas.map((replica) => [replica.name, replica]))
    this.strategy =
      options.strategy ?? new ConsistentHashSelection([...this.replicas.keys()])
    this.sink = options.metrics ?? noopMetrics
  }

  get replicaList(): readonly Replica[] {
    return [...this.replicas.values()]
  }

  async read<T>(
    key: string,
    query: (client: PrismaClient) => Promise<T>
  ): Promise<T> {
    if (this.replicas.size === 0 || getContext()?.consistency === "strong") {
      return query(this.primary)
    }

    for (const name of this.strategy.order(key)) {
      const replica = this.replicas.get(name)
      if (replica === undefined) continue

      try {
        const result = await replica.breaker.execute(() =>
          query(replica.client)
        )
        this.sink.count("db_reads_total", { target: "replica" })
        return result
      } catch (error) {
        if (isQueryError(error)) throw error
        this.sink.count("db_replica_fallbacks_total", { replica: name })
        this.options.onFallback?.(name, error)
      }
    }

    this.sink.count("db_reads_total", { target: "primary" })
    return query(this.primary)
  }
}

function buildDatabase(): Database {
  const replicas = env.DATABASE_REPLICA_URLS.map((url, index) =>
    createReplica(
      `replica-${index + 1}`,
      createObservedClient(url, "replica"),
      metrics
    )
  )
  return new Database(prisma, replicas, {
    metrics,
    onFallback: (replica, error) =>
      logger.warn({ error, replica }, "replica unavailable, trying the next"),
  })
}

export const database = buildDatabase()
