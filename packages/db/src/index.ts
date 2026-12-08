import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "../generated/prisma/client.js"

export type QueryInfo = {
  sql: string
  durationMs: number
}

export type CreatePrismaClientOptions = {
  // Called after every query, for metrics and slow-query logging. Bound
  // parameters are not passed on: they can contain personal data.
  onQuery?: (query: QueryInfo) => void
  // Connections in this client's pool. Left to the driver default when unset.
  maxConnections?: number
}

// This package never reads process.env. Each app validates DATABASE_URL at
// startup and builds its own client with this factory.
export function createPrismaClient(
  connectionString: string,
  options: CreatePrismaClientOptions = {}
): PrismaClient {
  const { onQuery, maxConnections } = options

  const client = new PrismaClient({
    adapter: new PrismaPg({
      connectionString,
      // A new connection to a remote database can take several seconds (TLS and
      // auth round trips), so allow for that and keep idle connections around
      // instead of paying the cost again after pg's 10s default.
      connectionTimeoutMillis: 20_000,
      idleTimeoutMillis: 5 * 60_000,
      ...(maxConnections !== undefined && { max: maxConnections }),
    }),
    // Prisma emits a query event only when asked to; skip the overhead when
    // nobody is listening.
    ...(onQuery !== undefined && {
      log: [{ emit: "event", level: "query" }],
    }),
  })

  if (onQuery !== undefined) {
    // `$on` is typed only for a client constructed with a literal `log` option,
    // and carrying that type through would change this function's return type
    // for every caller. The listener shape is Prisma's documented QueryEvent.
    const events = client as unknown as {
      $on(
        event: "query",
        listener: (event: { query: string; duration: number }) => void
      ): void
    }
    events.$on("query", (event) => {
      onQuery({ sql: event.query, durationMs: event.duration })
    })
  }

  return client
}

export { Prisma, PrismaClient } from "../generated/prisma/client.js"
export type {
  Activity,
  ApiKey,
  AuditLog,
  Comment,
  Incident,
  IncidentAssignee,
  IncidentDocument,
  IncidentStat,
  Invitation,
  Notification,
  Operation,
  Organization,
  OutboxEvent,
  ProcessedMessage,
  SagaInstance,
  Service,
  User,
} from "../generated/prisma/client.js"
