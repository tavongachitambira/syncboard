import { resolve } from "node:path"
import { config } from "dotenv"
import { z } from "zod"

config({ path: resolve(import.meta.dirname, "../.env"), quiet: true })

const schema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().int().positive().default(4001),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace"])
    .default("info"),
  WEB_URL: z.url().default("http://localhost:3000"),
  REDIS_URL: z.url(),
  // PEM with literal \n for newlines. Verification only; no private key here.
  JWT_PUBLIC_KEY: z.string().min(1),

  // ── Service identity ───────────────────────────────────────────────────────
  SERVICE_NAME: z.string().min(1).default("syncboard-socket"),
  APP_VERSION: z.string().min(1).default("0.0.0"),
  // Address other services reach this one on (service registry).
  SERVICE_URL: z.url().optional(),

  // ── Operations ─────────────────────────────────────────────────────────────
  // Same rule as the API: /metrics answers only to a caller holding this token,
  // and does not exist in production until it is set.
  INTERNAL_TOKEN: z.string().min(16).optional(),
  PROMETHEUS_METRICS_ENABLED: z.stringbool().default(true),

  // ── Event bridge ───────────────────────────────────────────────────────────
  // Consume the domain event stream and push events to connected clients. Turn
  // off on an instance that should only host connections.
  EVENT_BRIDGE_ENABLED: z.stringbool().default(true),
})

const parsed = schema.safeParse(process.env)

if (!parsed.success) {
  console.error(`Invalid environment:\n${z.prettifyError(parsed.error)}`)
  process.exit(1)
}

export const env = parsed.data
