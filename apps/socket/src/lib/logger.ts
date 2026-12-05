import { loggerOptions } from "@workspace/chassis"
import pino from "pino"
import { env } from "../env.js"

// Structured JSON with the service identity and, where a trace is active, its
// ids (see the chassis logging options).
export const logger = pino({
  ...loggerOptions({
    level: env.LOG_LEVEL,
    service: env.SERVICE_NAME,
    version: env.APP_VERSION,
    environment: env.NODE_ENV,
  }),
  redact: ["req.headers.cookie", "req.headers.authorization"],
  ...(env.NODE_ENV === "development" && {
    transport: { target: "pino-pretty", options: { colorize: true } },
  }),
})
