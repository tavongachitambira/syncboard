import { loggerOptions } from "@workspace/chassis"
import pino from "pino"
import { env } from "../env.js"

// Structured JSON with the service identity and, inside a request, the request
// and trace ids (see the chassis logging options).
export const logger = pino({
  ...loggerOptions({
    level: env.LOG_LEVEL,
    service: env.SERVICE_NAME,
    version: env.APP_VERSION,
    environment: env.NODE_ENV,
  }),
  ...(env.NODE_ENV === "development" && {
    transport: { target: "pino-pretty", options: { colorize: true } },
  }),
})
