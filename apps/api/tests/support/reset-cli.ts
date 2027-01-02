import { emptyDatabase, emptyRedis } from "./reset.js"

// Empties the database and Redis named by TEST_DATABASE_URL and TEST_REDIS_URL.
// The web app's end-to-end tests run this before they start the API.

const databaseUrl = process.env["TEST_DATABASE_URL"]
const redisUrl = process.env["TEST_REDIS_URL"]
if (databaseUrl === undefined || redisUrl === undefined) {
  throw new Error("Set TEST_DATABASE_URL and TEST_REDIS_URL")
}

await emptyDatabase(databaseUrl)
await emptyRedis(redisUrl)
