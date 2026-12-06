import { spawn, type ChildProcess } from "node:child_process"
import { createServer } from "node:net"
import { resolve } from "node:path"
import { Redis } from "ioredis"
import { exportPKCS8, exportSPKI, generateKeyPair } from "jose"
import { createPrismaClient } from "@workspace/db"
import type { TestProject } from "vitest/node"

// The component tests run the real API and the real socket server (separate
// processes, started from their entry points) against a real Postgres and
// Redis, and talk to them over HTTP and WebSocket only.
//
// They run when both TEST_DATABASE_URL and TEST_REDIS_URL are set, and are
// skipped otherwise, so `pnpm test` works on a machine with neither.
//
//   TEST_DATABASE_URL  a database whose name ends in _test, with the migrations
//                      applied (pnpm --filter @workspace/db exec prisma migrate deploy);
//                      every table is emptied before every run
//   TEST_REDIS_URL     a Redis database that is not 0, e.g. redis://localhost:6379/15;
//                      it is emptied before every run

export type Stack = {
  apiUrl: string
  socketUrl: string
  databaseUrl: string
  redisUrl: string
  internalToken: string
}

declare module "vitest" {
  export interface ProvidedContext {
    stack: Stack | null
  }
}

const REPO_ROOT = resolve(import.meta.dirname, "../../../..")
const READY_TIMEOUT_MS = 60_000
const STOP_TIMEOUT_MS = 15_000

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      server.close(() => {
        if (typeof address === "object" && address !== null) {
          resolvePort(address.port)
        } else {
          reject(new Error("could not find a free port"))
        }
      })
    })
  })
}

// One service started the way an operator would: `node --import tsx src/server.ts`.
class ManagedService {
  // Log lines at error level or above, and anything that looked like a crash.
  readonly errors: string[] = []
  private readonly child: ChildProcess
  private exitCode: number | null | undefined
  private readonly exited: Promise<void>
  private pending = ""

  constructor(
    readonly name: string,
    directory: string,
    env: Record<string, string>
  ) {
    this.child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
      cwd: resolve(REPO_ROOT, directory),
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    })
    this.child.stdout?.on("data", (chunk: Buffer) => this.read(chunk))
    this.child.stderr?.on("data", (chunk: Buffer) => this.read(chunk))
    this.exited = new Promise((resolveExit) => {
      this.child.once("exit", (code) => {
        this.exitCode = code
        resolveExit()
      })
    })
  }

  private read(chunk: Buffer): void {
    this.pending += chunk.toString()
    const lines = this.pending.split("\n")
    this.pending = lines.pop() ?? ""
    for (const line of lines) this.inspect(line)
  }

  private inspect(line: string): void {
    if (line.trim() === "") return
    try {
      const entry: unknown = JSON.parse(line)
      if (
        typeof entry === "object" &&
        entry !== null &&
        "level" in entry &&
        typeof entry.level === "number" &&
        entry.level >= 50
      ) {
        this.errors.push(line.slice(0, 2_000))
      }
    } catch {
      // Not a log line (a warning, a stack trace). Keep what looks like a crash.
      if (/\b(Error|Unhandled|ECONN|EADDRINUSE)\b/.test(line)) {
        this.errors.push(line.slice(0, 2_000))
      }
    }
  }

  async waitUntilReady(url: string): Promise<void> {
    const deadline = Date.now() + READY_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (this.exitCode !== undefined) {
        throw new Error(
          `${this.name} exited with code ${String(this.exitCode)} before it was ready:\n${this.errors.join("\n")}`
        )
      }
      try {
        const response = await fetch(`${url}/ready`)
        if (response.ok) return
      } catch {
        // Not listening yet.
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 200))
    }
    throw new Error(`${this.name} was not ready within ${READY_TIMEOUT_MS} ms`)
  }

  // SIGTERM is how an orchestrator stops it, so this also exercises graceful
  // shutdown: a process that does not exit in time is killed and reported.
  async stop(): Promise<void> {
    if (this.exitCode === undefined) {
      this.child.kill("SIGTERM")
      const timeout = setTimeout(() => {
        this.errors.push(
          `${this.name} did not stop within ${STOP_TIMEOUT_MS} ms`
        )
        this.child.kill("SIGKILL")
      }, STOP_TIMEOUT_MS)
      await this.exited
      clearTimeout(timeout)
    }
    if (this.pending !== "") this.inspect(this.pending)
  }
}

async function emptyRedis(url: string): Promise<void> {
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
async function emptyDatabase(url: string): Promise<void> {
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

export default async function setup(
  project: TestProject
): Promise<() => Promise<void>> {
  const databaseUrl = process.env["TEST_DATABASE_URL"]
  const redisUrl = process.env["TEST_REDIS_URL"]
  if (databaseUrl === undefined || redisUrl === undefined) {
    project.provide("stack", null)
    return () => Promise.resolve()
  }

  if (!/\/[^/?]*_test(\?|$)/.test(databaseUrl)) {
    throw new Error(
      "TEST_DATABASE_URL must name a database ending in _test: it is emptied before every run."
    )
  }
  await emptyDatabase(databaseUrl)
  await emptyRedis(redisUrl)

  const { publicKey, privateKey } = await generateKeyPair("RS256", {
    extractable: true,
  })
  const jwtPrivateKey = await exportPKCS8(privateKey)
  const jwtPublicKey = await exportSPKI(publicKey)
  const internalToken = "component-test-internal-token"
  const [apiPort, workerPort, socketPort] = await Promise.all([
    freePort(),
    freePort(),
    freePort(),
  ])
  const apiUrl = `http://127.0.0.1:${apiPort}`
  const socketUrl = `http://127.0.0.1:${socketPort}`

  const api = new ManagedService("api", "apps/api", {
    NODE_ENV: "test",
    LOG_LEVEL: "warn",
    PORT: String(apiPort),
    WORKER_PORT: String(workerPort),
    DATABASE_URL: databaseUrl,
    DATABASE_REPLICA_URLS: "",
    REDIS_URL: redisUrl,
    CACHE_REDIS_URL: redisUrl,
    JWT_PRIVATE_KEY: jwtPrivateKey,
    JWT_PUBLIC_KEY: jwtPublicKey,
    INTERNAL_TOKEN: internalToken,
    WEB_URL: "http://localhost:3000",
    SERVICE_URL: apiUrl,
    OUTBOX_POLL_INTERVAL_MS: "100",
    // The tests are many requests from one address; the limiter has its own tests.
    RATE_LIMIT_USER_PER_MINUTE: "1000000",
    RATE_LIMIT_ANON_PER_MINUTE: "1000000",
    RATE_LIMIT_AUTH_PER_HOUR: "1000000",
  })
  const socket = new ManagedService("socket", "apps/socket", {
    NODE_ENV: "test",
    LOG_LEVEL: "warn",
    PORT: String(socketPort),
    REDIS_URL: redisUrl,
    JWT_PUBLIC_KEY: jwtPublicKey,
    INTERNAL_TOKEN: internalToken,
    WEB_URL: "http://localhost:3000",
    SERVICE_URL: socketUrl,
  })

  try {
    await Promise.all([
      api.waitUntilReady(apiUrl),
      socket.waitUntilReady(socketUrl),
    ])
  } catch (error) {
    await Promise.all([api.stop(), socket.stop()])
    throw error
  }

  project.provide("stack", {
    apiUrl,
    socketUrl,
    databaseUrl,
    redisUrl,
    internalToken,
  })

  return async () => {
    await Promise.all([api.stop(), socket.stop()])
    const problems = [...api.errors, ...socket.errors]
    if (problems.length > 0) {
      throw new Error(
        `The services logged errors during the run:\n${problems.join("\n")}`
      )
    }
  }
}
