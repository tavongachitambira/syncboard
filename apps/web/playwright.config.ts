import { generateKeyPairSync } from "node:crypto"
import { defineConfig, devices } from "@playwright/test"

import {
  API_ORIGIN,
  API_URL,
  SOCKET_URL,
  WEB_URL,
} from "./tests/e2e/support/urls"

// The tests run the whole product: the API, the socket server and a production
// build of the web app, on their own ports and against a throwaway database, so
// they never collide with `pnpm dev` or touch its data.

function required(name: string): string {
  const value = process.env[name]
  if (!value) {
    throw new Error(
      `${name} is not set. See "End-to-end tests" in the root README.md.`
    )
  }
  return value
}

const databaseUrl = required("TEST_DATABASE_URL")
const redisUrl = required("TEST_REDIS_URL")

// Signs the run's access tokens. A new pair every run; nothing to keep.
const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
})

// What a run depends on is set here, and wins over apps/*/.env: the services
// only take from those files what is not already set.
const serverEnv = {
  NODE_ENV: "test",
  LOG_LEVEL: "warn",
  WEB_URL,
  REDIS_URL: redisUrl,
  JWT_PUBLIC_KEY: publicKey,
}

const gracefulShutdown = { signal: "SIGTERM", timeout: 15_000 } as const

export default defineConfig({
  testDir: "./tests/e2e",
  // One at a time: the tests share a database, and the overview shows whatever
  // is newest in it.
  workers: 1,
  reporter: [["list"], ["html", { open: "never" }]],
  expect: { timeout: 10_000 },
  use: {
    baseURL: WEB_URL,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        // Set to "chrome" to use an installed Chrome instead of the download.
        // This suite is not a Turborepo task, so turbo.json need not know.
        // eslint-disable-next-line turbo/no-undeclared-env-vars
        channel: process.env["PLAYWRIGHT_CHANNEL"],
      },
    },
  ],
  // Started in this order, each once the one before it answers.
  webServer: [
    {
      name: "api",
      // Empties the database and Redis and loads the demo data first.
      command: [
        "pnpm --filter @workspace/api exec tsx tests/support/reset-cli.ts",
        "pnpm --filter @workspace/db db:seed",
        "pnpm --filter @workspace/api start",
      ].join(" && "),
      url: `${API_ORIGIN}/ready`,
      env: {
        ...serverEnv,
        PORT: new URL(API_ORIGIN).port,
        DATABASE_URL: databaseUrl,
        DATABASE_REPLICA_URLS: "",
        CACHE_REDIS_URL: redisUrl,
        JWT_PRIVATE_KEY: privateKey,
        TRUST_PROXY: "0",
        RUN_WORKERS: "true",
        OUTBOX_POLL_INTERVAL_MS: "100",
        // Every request comes from one address; the limits have their own tests.
        RATE_LIMIT_USER_PER_MINUTE: "1000000",
        RATE_LIMIT_ANON_PER_MINUTE: "1000000",
        RATE_LIMIT_AUTH_PER_HOUR: "1000000",
      },
      gracefulShutdown,
      timeout: 120_000,
    },
    {
      name: "socket",
      command: "pnpm --filter @workspace/socket start",
      url: `${SOCKET_URL}/ready`,
      env: {
        ...serverEnv,
        PORT: new URL(SOCKET_URL).port,
        EVENT_BRIDGE_ENABLED: "true",
      },
      gracefulShutdown,
    },
    {
      name: "web",
      // The API's address is built into the bundle, hence a build of its own.
      command: `pnpm build && pnpm start --port ${new URL(WEB_URL).port}`,
      url: `${WEB_URL}/login`,
      env: {
        NEXT_PUBLIC_API_URL: API_URL,
        NEXT_PUBLIC_SOCKET_URL: SOCKET_URL,
        NEXT_TELEMETRY_DISABLED: "1",
      },
      timeout: 300_000,
    },
  ],
})
