import { HTTP_DURATION_BUCKETS, PrometheusMetrics } from "@workspace/chassis"
import { env } from "../env.js"
import { logger } from "./logger.js"

// Metric names follow apps/docs/engineering/observability.md.
export const metrics = new PrometheusMetrics({
  service: env.SERVICE_NAME,
  onError: (error) => logger.warn({ error }, "could not record a metric"),
})

metrics.describe(
  "http_requests_total",
  "HTTP requests handled, by method, route and status code."
)
metrics.describe(
  "http_request_duration_seconds",
  "HTTP request duration in seconds.",
  HTTP_DURATION_BUCKETS
)
metrics.describe(
  "db_query_duration_seconds",
  "Database query duration in seconds, by pool role.",
  [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5]
)
metrics.describe("incidents_created_total", "Incidents created.")
metrics.describe("incidents_resolved_total", "Incidents resolved.")
metrics.describe(
  "domain_events_total",
  "Domain events committed to the outbox, by type."
)
metrics.describe(
  "outbox_published_total",
  "Outbox events published to the event stream."
)
metrics.describe(
  "outbox_failed_total",
  "Outbox publish attempts that failed, by outcome (retry or dead)."
)
metrics.describe(
  "outbox_relay_paused_total",
  "Relay polls skipped because the event stream was above its high watermark."
)
metrics.describe(
  "outbox_oldest_pending_seconds",
  "Age of the oldest event waiting to be published."
)
metrics.describe(
  "requests_shed_total",
  "Requests refused to protect the process, by reason."
)
metrics.describe(
  "rate_limited_total",
  "Requests refused by a rate limit, by limiter."
)
metrics.describe(
  "cache_requests_total",
  "Cache lookups, by cache and result (hit or miss)."
)
metrics.describe(
  "circuit_breaker_state",
  "State of a circuit breaker: 0 closed, 1 half-open, 2 open."
)
metrics.describe(
  "circuit_breaker_rejections_total",
  "Calls refused because a circuit breaker was open."
)
metrics.describe(
  "commands_total",
  "Commands executed on a command bus, by command and outcome."
)
metrics.describe(
  "command_duration_seconds",
  "Time to execute a command, by command."
)
metrics.describe(
  "consumer_messages_total",
  "Messages handled by an event consumer, by consumer and result (processed or duplicate)."
)
metrics.describe(
  "consumer_errors_total",
  "Errors reported by the event stream consumers."
)
metrics.describe(
  "db_reads_total",
  "Reads routed to a database, by target (replica name or primary)."
)
metrics.describe(
  "db_replica_fallbacks_total",
  "Reads that left a replica for the next one or the primary after a failure."
)
metrics.describe(
  "event_loop_lag_seconds",
  "How late the event loop runs its timers, in seconds."
)
metrics.describe("exceptions_total", "Unhandled errors reported, by type.")
metrics.describe(
  "incident_history_drift",
  "Recently changed incidents whose stored state differs from their replayed activity history."
)
metrics.describe(
  "incident_stats_drift_cells",
  "Dashboard counters that differ from the incidents table."
)
metrics.describe("job_duration_seconds", "Maintenance job duration, by job.")
metrics.describe("jobs_total", "Maintenance jobs run, by job and outcome.")
metrics.describe(
  "rate_limiter_errors_total",
  "Requests let through because a rate limiter was unavailable."
)
metrics.describe(
  "sagas_total",
  "Sagas finished, by type and outcome (completed, compensated, failed)."
)
metrics.describe("build_info", "Version of the running build.")
