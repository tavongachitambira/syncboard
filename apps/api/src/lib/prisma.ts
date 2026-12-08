import { createPrismaClient } from "@workspace/db"
import { env } from "../env.js"
import { logger } from "./logger.js"
import { metrics } from "./metrics.js"

export type PoolRole = "primary" | "replica"

// Every client reports its query durations (the db_query_duration_seconds
// metric) and logs queries slower than SLOW_QUERY_MS. The log carries the SQL
// text with placeholders, never the bound values.
export function createObservedClient(url: string, role: PoolRole) {
  return createPrismaClient(url, {
    onQuery: ({ sql, durationMs }) => {
      metrics.observe("db_query_duration_seconds", durationMs / 1000, { role })
      if (durationMs >= env.SLOW_QUERY_MS) {
        logger.warn({ durationMs, role, sql: sql.slice(0, 500) }, "slow query")
      }
    },
  })
}

// The primary: every write, and every read that must see the latest data.
export const prisma = createObservedClient(env.DATABASE_URL, "primary")
