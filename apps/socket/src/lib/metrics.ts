import { PrometheusMetrics } from "@workspace/chassis"
import { env } from "../env.js"
import { logger } from "./logger.js"

export const metrics = new PrometheusMetrics({
  service: env.SERVICE_NAME,
  onError: (error) => logger.warn({ error }, "metrics recording failed"),
})

metrics.describe("socket_connections_active", "Open Socket.IO connections.")
metrics.describe("socket_connections_total", "Connections accepted.")
metrics.describe(
  "socket_disconnects_total",
  "Connections closed, by Socket.IO reason."
)
metrics.describe(
  "socket_bridge_events_total",
  "Domain events turned into socket pushes, by event type."
)
metrics.describe(
  "socket_bridge_actions_total",
  "Pushes and evictions applied to rooms, by action."
)
metrics.describe(
  "socket_bridge_skipped_total",
  "Stream messages acknowledged without effect, by reason."
)
metrics.describe(
  "socket_bridge_errors_total",
  "Errors reported by the event bridge's stream consumer."
)
metrics.describe("build_info", "Version of the running build.")
