import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Gives src/env.ts values to parse in unit tests; see the file.
    setupFiles: ["tests/support/env.ts"],
    // Starts the API for tests/component when TEST_DATABASE_URL and
    // TEST_REDIS_URL are set; does nothing otherwise.
    globalSetup: ["tests/support/global-setup.ts"],
    testTimeout: 15_000,
    hookTimeout: 60_000,
  },
})
