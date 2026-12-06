import { resolve } from "node:path"
import { commaSeparatedList, loadConfig } from "@workspace/chassis"
import { config } from "dotenv"
import { z } from "zod"

config({ path: resolve(import.meta.dirname, "../.env"), quiet: true })

const positiveInt = (fallback: number) =>
  z.coerce.number().int().positive().default(fallback)

const schema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  WEB_URL: z.url().default("http://localhost:3000"),
  // How many reverse proxies sit in front of the API (1 for a single Nginx or
  // Caddy). Without it req.ip is the proxy's address, so the per-IP rate limits
  // would be shared by every client. Leave at 0 when clients connect directly:
  // X-Forwarded-For is then ignored and cannot be spoofed.
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  DATABASE_URL: z.url(),
  // Read replicas, comma separated. Reads that tolerate replica lag (lists,
  // dashboard) are spread over them; everything else uses DATABASE_URL.
  DATABASE_REPLICA_URLS: commaSeparatedList.pipe(z.array(z.url())),
  REDIS_URL: z.url(),
  // Optional second Redis used only for caches. Caches want an eviction policy
  // (allkeys-lru); the primary Redis holds event streams, queues and refresh
  // tokens and must never evict (ADR-07). Falls back to REDIS_URL.
  CACHE_REDIS_URL: z.url().optional(),
  // PEM with literal \n for newlines. Only apps/api holds the private key.
  JWT_PRIVATE_KEY: z.string().min(1),
  JWT_PUBLIC_KEY: z.string().min(1),
  JWT_KEY_ID: z.string().min(1).default("v1"),

  // ── Service identity ───────────────────────────────────────────────────────
  SERVICE_NAME: z.string().min(1).default("syncboard-api"),
  APP_VERSION: z.string().min(1).default("0.0.0"),
  GIT_SHA: z.string().min(1).optional(),
  // Address other instances and tools reach this one on (service registry).
  SERVICE_URL: z.url().optional(),

  // ── Operations ─────────────────────────────────────────────────────────────
  // Shared secret for /metrics and /internal/*. In production those routes do
  // not exist until it is set.
  INTERNAL_TOKEN: z.string().min(16).optional(),
  PROMETHEUS_METRICS_ENABLED: z.stringbool().default(true),
  SLOW_QUERY_MS: positiveInt(200),

  // ── Back pressure and rate limits ──────────────────────────────────────────
  MAX_IN_FLIGHT_REQUESTS: positiveInt(500),
  // Requests are refused with 503 while the event loop lags this much.
  EVENT_LOOP_LAG_SHED_MS: positiveInt(250),
  RATE_LIMIT_USER_PER_MINUTE: positiveInt(500),
  RATE_LIMIT_ANON_PER_MINUTE: positiveInt(120),
  // Credential endpoints (register, login), per IP. security-design.md sets 20.
  RATE_LIMIT_AUTH_PER_HOUR: positiveInt(20),

  // ── Shutdown ───────────────────────────────────────────────────────────────
  // After /ready starts failing, wait this long before closing anything so the
  // load balancer stops sending new requests.
  DRAIN_DELAY_MS: z.coerce.number().int().min(0).default(0),
  SHUTDOWN_TIMEOUT_MS: positiveInt(10_000),

  // ── Event pipeline (outbox -> stream -> consumers) ─────────────────────────
  // Run the relay, consumers and job workers inside this process. Set to false
  // on web-only instances and run `worker.ts` elsewhere.
  RUN_WORKERS: z.stringbool().default(true),
  OUTBOX_POLL_INTERVAL_MS: positiveInt(500),
  OUTBOX_BATCH_SIZE: positiveInt(100),
  OUTBOX_MAX_ATTEMPTS: positiveInt(10),
  OUTBOX_RETENTION_DAYS: positiveInt(7),
  // The relay stops publishing while some consumer group is this many events
  // behind (undelivered plus unacknowledged), so a slow consumer makes events
  // wait in Postgres instead of piling up in Redis memory. The stream is also
  // trimmed to roughly EVENT_STREAM_MAX_LEN as a last-resort cap.
  EVENT_STREAM_HIGH_WATERMARK: positiveInt(10_000),
  EVENT_STREAM_MAX_LEN: positiveInt(100_000),
  // /ready reports the pipeline as degraded when the oldest unpublished event
  // has waited this long.
  PIPELINE_MAX_OUTBOX_AGE_SECONDS: positiveInt(60),
  // Port of the health/metrics listener of `worker.ts` (the API uses PORT).
  // Not 4001: that is the socket server's.
  WORKER_PORT: positiveInt(4002),
})

export const env = loadConfig(schema)
