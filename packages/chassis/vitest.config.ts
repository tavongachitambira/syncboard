import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Redis-backed tests share one server, so files must not interleave.
    fileParallelism: false,
    env: {
      TEST_REDIS_URL: process.env["TEST_REDIS_URL"] ?? "",
    },
  },
})
