# Observability

**Project:** SyncBoard

**Version:** 1.0

**Status:** Draft

---

# Purpose

This document defines the observability strategy for SyncBoard.

It covers structured logging, metrics, health checks, alerting, and distributed tracing.

Observability is the ability to understand the internal state of the system from its external outputs. Without it, production failures are invisible until a user reports them.

---

# Three Pillars

| Pillar | Tool | Status |
|--------|------|--------|
| Logs | Pino | MVP |
| Metrics | Prometheus + Grafana | MVP |
| Traces | OpenTelemetry | Future |

---

# Logging

## Logger

All applications use **Pino** for structured JSON logging.

```ts
import pino from "pino"

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  ...(process.env.NODE_ENV !== "production" && {
    transport: {
      target: "pino-pretty",
      options: { colorize: true },
    },
  }),
})
```

In development, logs are pretty-printed for readability.

In production, logs are emitted as JSON for ingestion by a log aggregator.

---

## Log Levels

| Level | When to Use |
|-------|-------------|
| `fatal` | Application is about to crash |
| `error` | Unhandled exception or critical failure |
| `warn` | Degraded behavior or recoverable failure |
| `info` | Normal significant events (startup, shutdown, request lifecycle) |
| `debug` | Detailed information for debugging (disabled in production) |
| `trace` | Granular tracing (disabled in production) |

Default production log level: `info`.

---

## What to Log

Always log:

- Application startup (port, environment, database connection status)
- Application shutdown
- Unhandled errors and exceptions
- Authentication events (login, logout, failed attempts)
- Authorization failures
- Business-critical operations (incident created, incident resolved)
- External service failures (database, Redis, third-party APIs)
- WebSocket connection and disconnection

Never log:

- Passwords, tokens, or API secrets
- Token values or auth cookies
- Personal data (email, display name) unless necessary for debugging
- Request/response bodies by default (too verbose and may contain sensitive data)

---

## Log Structure

Every log entry includes:

```json
{
  "level": "info",
  "time": 1719304800000,
  "pid": 1234,
  "hostname": "api-pod-7b9d4",
  "msg": "Incident created",
  "incidentId": "550e8400-e29b-41d4-a716-446655440000",
  "organizationId": "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
  "userId": "6ba7b814-9dad-11d1-80b4-00c04fd430c8",
  "requestId": "01J..."
}
```

Structured fields allow log aggregators to filter, query, and alert on specific values.

---

## Request Logging

HTTP request logging uses a Pino middleware.

Log on response, not on request arrival, to capture the status code and duration:

```
POST /api/v1/incidents 201 42ms
```

Sensitive headers (Authorization, Cookie) are redacted automatically.

---

## Request IDs

Every inbound request receives a unique ID.

```ts
import { randomUUID } from "crypto"

app.use((req, _res, next) => {
  req.id = req.headers["x-request-id"] as string ?? randomUUID()
  next()
})
```

The request ID propagates through all log entries for that request and is returned in the `X-Request-ID` response header.

This allows end-to-end tracing of a single request across log entries.

---

# Metrics

## Prometheus

Applications expose a `/metrics` endpoint in the Prometheus text exposition format.

The `prom-client` library handles collection.

```ts
import { collectDefaultMetrics, Registry } from "prom-client"

const register = new Registry()
collectDefaultMetrics({ register })

app.get("/metrics", async (_req, res) => {
  res.set("Content-Type", register.contentType)
  res.end(await register.metrics())
})
```

Default metrics include Node.js process stats: CPU, memory, event loop lag, garbage collection.

---

## Custom Metrics

Define application-level metrics that reflect business and infrastructure state.

### API

| Metric | Type | Description |
|--------|------|-------------|
| `http_requests_total` | Counter | Total HTTP requests by method, route, status |
| `http_request_duration_seconds` | Histogram | Request duration by method and route |
| `db_query_duration_seconds` | Histogram | Database query duration, by pool `role` (`primary` or `replica`) |
| `db_reads_total` | Counter | Reads routed to the primary or to a replica, by `target` |
| `db_replica_fallbacks_total` | Counter | Reads that left a replica for the next one or the primary after a failure, by `replica` |
| `commands_total` | Counter | Commands executed on a command bus, by `command` and `outcome` (`ok` or `failed`) |
| `command_duration_seconds` | Histogram | Time to execute a command, by `command` |
| `exceptions_total` | Counter | Unhandled errors reported to the exception tracker, by `type` |
| `build_info` | Gauge | Always 1; labels `version` and `git_sha` identify the running build |

### Back Pressure and Rate Limiting

| Metric | Type | Description |
|--------|------|-------------|
| `requests_shed_total` | Counter | Requests refused with 503 to protect the process, by `reason` (`in_flight_limit` or `event_loop_lag`) |
| `event_loop_lag_seconds` | Gauge | How late the event loop runs its timers, sampled every five seconds |
| `rate_limited_total` | Counter | Requests refused with 429, by `limiter` (`user`, `anonymous`, or a credential limiter such as `auth`) |
| `rate_limiter_errors_total` | Counter | Requests let through because the limit store was unavailable |
| `circuit_breaker_state` | Gauge | 0 closed, 1 half-open, 2 open, by `circuit` |
| `circuit_breaker_rejections_total` | Counter | Calls refused because a breaker was open, by `circuit` |
| `cache_requests_total` | Counter | Cache lookups, by `cache` and `result` (`hit` or `miss`) |

### Event Pipeline

Emitted by the API and the worker (ADR-08).

| Metric | Type | Description |
|--------|------|-------------|
| `domain_events_total` | Counter | Domain events committed to the outbox, by `type` |
| `outbox_published_total` | Counter | Outbox events published to the event stream |
| `outbox_failed_total` | Counter | Publish attempts that failed, by `outcome` (`retry`, or `dead` once the event is parked) |
| `outbox_relay_paused_total` | Counter | Relay polls skipped because a consumer group is above the high watermark |
| `outbox_oldest_pending_seconds` | Gauge | Age of the oldest event waiting to be published |
| `consumer_messages_total` | Counter | Messages handled by an event consumer, by `consumer` and `result` (`processed` or `duplicate`) |
| `consumer_errors_total` | Counter | Errors raised by event consumers, by `consumer` |
| `sagas_total` | Counter | Sagas finished, by `type` and `outcome` (`completed`, `compensated` or `failed`) |
| `jobs_total` | Counter | Maintenance jobs run, by `job` and `outcome` |
| `job_duration_seconds` | Histogram | Maintenance job duration, by `job` |
| `incident_stats_drift_cells` | Gauge | Dashboard counters that differ from the incidents table (detected by a job, not repaired) |
| `incident_history_drift` | Gauge | Recently changed incidents whose stored state differs from their replayed activity history |

### Socket Server

| Metric | Type | Description |
|--------|------|-------------|
| `socket_connections_active` | Gauge | Currently connected WebSocket clients |
| `socket_connections_total` | Counter | Connections accepted |
| `socket_disconnects_total` | Counter | Connections closed, by Socket.IO `reason` |
| `socket_bridge_events_total` | Counter | Domain events turned into socket pushes, by event `type` |
| `socket_bridge_actions_total` | Counter | Pushes and evictions applied to rooms, by `action` |
| `socket_bridge_skipped_total` | Counter | Stream messages acknowledged without effect, by `reason` |
| `socket_bridge_errors_total` | Counter | Errors raised by the bridge's stream consumer |

`socket_events_total`, `yjs_updates_total` and `presence_users_active` belong to collaboration and presence, which are not built yet, so they are not emitted.

### Business

| Metric | Type | Description |
|--------|------|-------------|
| `incidents_created_total` | Counter | Total incidents created |
| `incidents_resolved_total` | Counter | Total incidents resolved |
| `incidents_active` | Gauge | Currently open incidents (not emitted yet; the dashboard's `IncidentStat` counters hold the same numbers) |

`domain_events_total`, `incidents_created_total` and `incidents_resolved_total` are recorded by in-process listeners after the transaction commits, so a crash between the commit and the listener loses an increment. They are rates for dashboards, not ledgers; the ledger is the outbox and the audit trail.

---

## Grafana Dashboards

Grafana visualizes Prometheus metrics.

Recommended dashboards:

- **API Overview** — request rate, error rate, p50/p95/p99 latency
- **WebSocket** — active connections, event throughput, reconnection rate
- **Database** — query duration, connection pool usage
- **Business** — active incidents, resolution rate, incident severity distribution
- **Infrastructure** — CPU, memory, event loop lag per service

---

# Health Checks

Every service exposes a `/health` endpoint. It is liveness only: the process is up and the event loop answers. It checks no dependency on purpose, so a database outage does not get every instance restarted.

```ts
app.get("/health", async (_req, res) => {
  res.json({ status: "healthy" })
})
```

---

## Readiness Checks

A readiness endpoint verifies that dependencies are reachable before accepting traffic.

Readiness is a tree of probes (a composite, `packages/chassis/src/health/health.ts`) that reports as a whole and per part. Each probe is critical or not:

| Probe | Service | Critical | Down means |
|-------|---------|----------|------------|
| `database` | API | Yes | Not ready |
| `redis` | API, socket | Yes | Not ready |
| `database-{replica}` | API | No | Degraded: reads fall back to the next replica or the primary |
| `cache` | API (only with `CACHE_REDIS_URL`) | No | Degraded: lookups go to the database |
| `event-pipeline` | API | No | Degraded: the oldest unpublished event has waited too long, or a consumer group is too far behind. The probe's detail also reports how many events are parked |
| `event-bridge` | Socket | No | Degraded: connections work but nothing is pushed |

The overall status is `down` if any critical probe is down, otherwise `degraded` if any probe is degraded, otherwise `up`. `/ready` answers 200 for `up` and `degraded` and 503 for `down`, and it answers `503 {"status":"draining"}` once shutdown has begun, so a load balancer stops sending new requests before the process closes anything. A lagging event pipeline degrades an instance instead of failing it: events wait safely in Postgres, and taking the instance out of rotation would not help them.

The per-probe detail can name hosts, so it is returned only to a caller that presents the internal token; everyone else gets `{ "status": "<overall>" }`.

---

# Alerting

Alerts fire when metrics cross defined thresholds.

Recommended alerts:

| Alert | Condition |
|-------|-----------|
| High Error Rate | `5xx` responses exceed 1% of requests over 5 minutes |
| High Latency | p95 request duration exceeds 500ms over 5 minutes |
| Database Unreachable | Readiness check fails for 30 seconds |
| Redis Unreachable | Readiness check fails for 30 seconds |
| High Memory Usage | Process memory exceeds 80% of limit |
| WebSocket Spike | Active connections increase by 50% in 1 minute |
| Event Pipeline Behind | `outbox_oldest_pending_seconds` stays above 60 for 2 minutes |
| Event Parked | `outbox_failed_total{outcome="dead"}` increases: an event gave up and needs a person (`/internal/outbox`) |
| Counter Drift | `incident_stats_drift_cells` or `incident_history_drift` stays above 0 for 15 minutes |
| Load Shedding | `requests_shed_total` increases |
| Circuit Open | `circuit_breaker_state` equals 2 for 1 minute |

Alerts are routed to a notification channel (Slack, PagerDuty) rather than to email.

---

# Distributed Tracing (Future)

Version 2 will add distributed tracing via **OpenTelemetry**.

Traces will capture:

- The full request lifecycle across API and Socket servers
- Database query spans
- Redis operation spans
- WebSocket event processing

Traces connect directly to log entries via the `traceId` field injected into every logger context.

What exists today, without a tracing backend: every request has an `X-Request-ID` (the caller's, when it sends a valid one), a W3C `traceparent` from the caller is continued and otherwise a new trace is started, and both ids are in the logger context of anything logged while handling the request. An event committed to the outbox carries the `traceparent` of the request that caused it, and a consumer or the socket bridge logs under that trace while handling it, so a log search on one `traceId` finds the request, the event and the reactions to it across the API, the worker and the socket server. No spans are created or exported.

---

# Error Tracking (Future)

**Sentry** will be added for real-time error tracking.

Benefits over log-only error visibility:

- Groups related errors automatically
- Captures source maps for production stack traces
- Links errors to the release that introduced them
- Provides user impact counts

---

# Environment Variables

```
LOG_LEVEL=info
PROMETHEUS_METRICS_ENABLED=true
```

---

# Summary

Observability in SyncBoard starts with structured JSON logs from Pino, application and business metrics exposed to Prometheus, and health and readiness checks on every service. Grafana dashboards surface the system's state visually, and alerting rules ensure that failures are caught before users report them. Distributed tracing and error tracking are planned for Version 2 as the platform scales.
