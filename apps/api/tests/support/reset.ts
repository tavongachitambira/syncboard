import { Redis } from "ioredis"
import { createPrismaClient } from "@workspace/db"

// Emptying what a test run works against, for the component tests' global setup
// and, through reset-cli.ts, for the web app's end-to-end tests. Each refuses a
// target that doesn't look like a test one.

export async function emptyRedis(url: string): Promise<void> {
  const database = Number(new URL(url).pathname.slice(1) || "0")
  if (!Number.isInteger(database) || database === 0) {
    throw new Error(
      "TEST_REDIS_URL must select a dedicated database other than 0 (for example redis://localhost:6379/15): it is emptied before every run."
    )
  }
  const redis = new Redis(url, { maxRetriesPerRequest: 1 })
  try {
    await redis.flushdb()
  } finally {
    redis.disconnect()
  }
}

// Every table but the migration ledger, emptied, so a run starts from nothing
// and cannot be affected by what an earlier (or killed) run left behind.
export async function emptyDatabase(url: string): Promise<void> {
  if (!/\/[^/?]*_test(\?|$)/.test(url)) {
    throw new Error(
      "TEST_DATABASE_URL must name a database ending in _test: it is emptied before every run."
    )
  }
  const prisma = createPrismaClient(url, { maxConnections: 1 })
  try {
    await prisma.$executeRawUnsafe(`
      DO $$
      DECLARE name text;
      BEGIN
        FOR name IN
          SELECT tablename FROM pg_tables
          WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
        LOOP
          EXECUTE format('TRUNCATE TABLE %I RESTART IDENTITY CASCADE', name);
        END LOOP;
      END $$`)
  } finally {
    await prisma.$disconnect()
  }
}
