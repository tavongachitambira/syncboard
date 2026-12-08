// Runs before the imports of every test file. The API reads its configuration
// once, when src/env.ts is first imported, and refuses to start without a
// database, Redis and keys. Unit tests never use them, so give them inert
// values (anything already set in the environment wins).
const inert: Record<string, string> = {
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  DATABASE_URL: "postgresql://test:test@127.0.0.1:5432/test",
  REDIS_URL: "redis://127.0.0.1:6379",
  JWT_PRIVATE_KEY: "not-used-in-unit-tests",
  JWT_PUBLIC_KEY: "not-used-in-unit-tests",
}

for (const [name, value] of Object.entries(inert)) {
  process.env[name] ??= value
}
