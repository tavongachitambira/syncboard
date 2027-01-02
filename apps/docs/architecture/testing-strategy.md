# 15 - Testing Strategy

**Project:** SyncBoard

**Version:** 1.0

**Status:** Draft

---

# Purpose

This document defines the testing strategy for SyncBoard.

It establishes how the platform will be verified throughout development to ensure correctness, reliability, security, and maintainability.

Testing is performed continuously during development and automatically within the CI/CD pipeline.

---

# Testing Goals

The testing strategy aims to ensure:

- Correct business logic
- Stable APIs
- Reliable realtime synchronization
- Secure authentication
- High confidence deployments
- Regression prevention
- Scalable development

---

# Testing Pyramid

SyncBoard follows the Testing Pyramid.

```text
                    E2E Tests
                 (Few, High Value)

             Integration Tests
          (Database + API + Services)

             Unit Tests
      (Fast, Isolated, Numerous)
```

Unit tests form the largest portion of the test suite.

---

# Testing Stack

| Layer | Tool |
|--------|------|
|Test Runner|Vitest|
|Assertions|Vitest|
|API Testing|Supertest|
|Frontend Testing|React Testing Library|
|Component Testing|Vitest + RTL|
|End-to-End|Playwright|
|Mocking|Vitest|
|Database|Test PostgreSQL|
|Realtime|Socket.IO Client|
|Coverage|c8 / V8 Coverage|

---

# Test Organization

```
apps/

    api/
        src/
        tests/

    socket/
        src/
        tests/

    web/
        src/
        tests/

packages/

    shared/

    db/
```

Every module owns its own tests.

---

# Unit Testing

Unit tests verify individual functions.

Examples

- Validation
- Business rules
- Utilities
- Domain services

They should not require:

- Database
- Redis
- Network
- WebSocket

---

# Example Unit Tests

Incident Service

- Create incident
- Resolve incident
- Reject invalid status
- Validate severity

---

Validation

- Invalid email
- Invalid password
- Missing title
- Invalid severity

---

Utilities

- Date formatting
- Permission helpers
- ID generation

---

# Integration Testing

Integration tests verify interactions between components.

Examples

- Controller → Service
- Service → Repository
- Repository → Database
- API → Authentication

Real infrastructure should be used where practical.

---

# API Testing

Every endpoint should be tested.

Examples

Authentication

```
POST /auth/login
```

Verify

- Success
- Invalid password
- Missing fields
- Locked account

---

Incident API

```
POST /incidents
```

Verify

- Creation
- Validation
- Authorization
- Activity creation
- Notification generation

---

Comment API

Verify

- Creation
- Listing
- Deletion
- Organization isolation

---

# Database Testing

Verify

- Foreign keys
- Cascade rules
- Transactions
- Constraints
- Index behavior

Example

Creating an incident should also create:

- Assignments
- Activity
- Outbox events

All within one transaction. Notifications, the audit entry and the dashboard counters are written afterwards by consumers of those events, each in a transaction of its own, so they are verified through the pipeline (see Notification Testing and Server-Side Test Suites).

---

# Authentication Testing

Verify

- Registration
- Login
- Logout
- Access token verification
- Access token expiration
- Refresh token flow
- Refresh token revocation on logout
- Tampered/invalid signature rejection
- Unauthorized access

---

# Authorization Testing

Every protected endpoint should verify:

- Owner access
- Admin access
- Engineer access
- Viewer restrictions

Cross-organization access must always fail.

---

# Realtime Testing

Realtime tests verify Socket.IO behavior.

Examples

- Connect
- Disconnect
- Join room
- Leave room
- Broadcast event
- Reconnect

---

# Yjs Collaboration Testing

Verify

- Two users editing simultaneously
- Merge correctness
- Snapshot creation
- Operation persistence
- Recovery after reconnect

No document corruption should occur.

---

# Presence Testing

Verify

- User joins
- User leaves
- Multiple participants
- Unexpected disconnect
- Automatic cleanup

---

# Notification Testing

Verify

Business event (recorded in the outbox with the change)

↓

Notification consumer creates the notification (database persistence)

↓

`notification.created` event

↓

WebSocket push to the recipient's own room, and to nobody else

Also verify that nobody is told of their own action, that a notification is created once however many times its event is delivered, and that an inbox lists newest first, marks read once, and hides archived items unless asked.

---

# Activity Testing

Verify every business action creates an activity.

Examples

- Incident created
- Assignment added
- Comment posted
- Severity changed
- Incident resolved

Activities should be immutable.

---

# Server-Side Test Suites

The API, the socket server and the chassis library each have a suite, run with `vitest run` from the package. Nothing beyond Node is needed to run them: the parts that need Postgres or Redis switch themselves on only when told where those are, and are skipped otherwise.

| Suite | Where | Needs | Covers |
|-------|-------|-------|--------|
| API unit | `apps/api/tests/unit` | Nothing | Rules and wiring without I/O: the incident state machine and aggregate, the query builder, visitors, authorization policy, error translators, idempotency, the dashboard composer, history replay, saga recovery order, rate-limit middleware, and the Prisma schema reader. Also two checks on the code itself, below |
| API component | `apps/api/tests/component` | `TEST_DATABASE_URL`, `TEST_REDIS_URL` | The real API and socket server, started as separate processes from their entry points, against real Postgres and Redis, driven over HTTP and WebSocket only |
| Socket | `apps/socket/tests` | Nothing | Handshake and token expiry, rooms, the event bridge, the HTTP endpoints |
| Chassis | `packages/chassis/tests` | `TEST_REDIS_URL` for the Redis-backed tests | Cache and rate-limit strategies, circuit breaker, retry and timeout, message broker, command bus, iterators, health and lifecycle pieces |

## Checks on the code itself

- **Architecture test.** Modules import each other only through `*.queries`, `*.cached` and `*.bus`; workspace packages respect their layering (`shared` stays usable in a browser, the chassis imports no other workspace package, the web app imports no server code); there are no import cycles. Each rule is also run against a seeded violation, so a rule that stopped matching anything would fail rather than pass quietly.
- **Event contract test.** Every event type has a fixture, is handled by every consumer, and routes to the right socket room; a reader ignores fields a newer producer added and refuses an unknown schema version; nothing sent to a client contains an email address.
- **Schema drift test** (a component test, because it reads the migrated database). Migrations are SQL files and `schema.prisma` describes the same database a second time. The test compares the migrated database's columns, indexes, foreign keys and enums with the schema (read by `tests/support/prisma-schema.ts`, without a Prisma engine) and fails when they disagree. It was checked by breaking each kind of difference on purpose.

## Component tests

What they cover: tenant isolation, incidents and their versioning, the catalogue (services, members), notifications, the dashboard and its cache, idempotent creation, the registration saga and its recovery, the outbox and the consumers, the maintenance jobs, delivery to sockets, and the schema.

They need two things, which you provide:

| Variable | Requirement |
|----------|-------------|
| `TEST_DATABASE_URL` | A database whose name ends in `_test`, with the migrations applied (`pnpm --filter @workspace/db exec prisma migrate deploy`, or each `migration.sql` applied with `psql`). **Every table is emptied before every run.** |
| `TEST_REDIS_URL` | A Redis database other than 0, for example `redis://localhost:6379/15`. **It is emptied before every run.** |

Both are refused when they do not look like test targets. With either missing, the component tests are skipped and `vitest run` still passes.

The services are stopped with SIGTERM at the end, which exercises graceful shutdown. The run fails if either service logged anything at error level or did not stop in time, so an error that no assertion looked for still fails the build.

One test starts a second process, a standalone worker, beside the API process that already runs the background work. Both compete for the same events while incidents are created, and the test checks that each event still has its audit entry, notification and dashboard count exactly once, that nothing is parked, that the worker logged no errors, and that it handled messages itself. Redelivery of a single message is covered separately, in the pipeline tests and the chassis broker tests (the Redis ones need `TEST_REDIS_URL`).

## Not covered

- The `Dockerfile`, `docker/compose.yaml` and the nginx configuration were validated as far as they can be without a container runtime (the Compose file with `docker compose config`, the nginx file with a parser, the Redis files by starting Redis with them). They have not been built or run.
- More than one API process behind a load balancer, and more than one socket server. The tests run one of each, plus the second worker above.
- Failover of Postgres or Redis, network partitions, and load or soak behaviour.
- A continuous-integration workflow. The repository has none, so the component tests only run where someone provides the two variables.

---

# Frontend Component Testing

Test reusable components.

Examples

- Buttons
- Dialogs
- Forms
- Incident Card
- Timeline
- Notification List

Verify

- Rendering
- Accessibility
- User interaction
- State changes

---

# Page Testing

Verify

Dashboard

- Loading state
- Empty state
- Data rendering

Incident Workspace

- Shared notes
- Timeline
- Participants
- Comments

---

# End-to-End Testing

Playwright verifies complete user workflows. The specs are in `apps/web/tests/e2e` and run with `pnpm --filter web test:e2e` (see the README for what they need). So far they cover signing in and incidents (the workflow below, plus the list, the incident page and the overview), not the other workflows.

Examples

---

## User Registration

```
Visit Register

↓

Create Organization

↓

Login

↓

Dashboard Opens
```

---

## Incident Workflow

```
Login

↓

Create Incident

↓

Assign User

↓

Update Status

↓

Resolve Incident
```

---

## Collaboration Workflow

```
Open Browser A

↓

Open Browser B

↓

Join Same Incident

↓

Edit Notes

↓

Verify Synchronization
```

---

## Notification Workflow

```
Assign User

↓

Notification Generated

↓

Notification Displayed
```

---

# Performance Testing

Measure

- API latency
- WebSocket latency
- Database queries
- Large incident loading
- Concurrent editing

Future

k6

Locust

---

# Load Testing

Simulate

- 100 users
- 500 users
- 1000 websocket connections

Measure

- CPU
- Memory
- Redis
- Database

---

# Security Testing

Verify

- SQL Injection
- XSS
- CSRF
- Authentication bypass
- Authorization bypass
- Rate limiting

---

# Accessibility Testing

Verify

- Keyboard navigation
- Screen readers
- Color contrast
- Focus indicators
- ARIA labels

Use

- axe-core
- Lighthouse

---

# Browser Testing

Supported

- Chrome
- Firefox
- Edge
- Safari

Future

Mobile browsers

---

# Regression Testing

Every bug should receive:

1. Failing test
2. Fix
3. Passing test

This prevents future regressions.

---

# Test Data

Use dedicated fixtures.

Examples

Organizations

Members

Services

Incidents

Comments

Avoid sharing mutable test data between tests.

---

# Mocking Strategy

Mock

- Email
- Stripe
- External APIs
- Monitoring integrations

Do not mock

- Business logic
- Database behavior (integration tests)
- Validation

---

# Code Coverage

Minimum targets

| Layer | Coverage |
|--------|----------|
|Domain Services|95%|
|API|90%|
|Validation|100%|
|Shared Utilities|95%|
|Frontend Components|80%|
|Overall Project|90%|

Coverage is a guide, not a substitute for meaningful tests.

---

# Continuous Integration

Every pull request executes

- Install dependencies
- Type check
- Lint
- Unit tests
- Integration tests
- Build

Deployment is blocked if any stage fails.

---

# Testing Environments

Development

- Fast feedback
- Mock external services

Testing

- Real PostgreSQL
- Real Redis

Staging

- Mirrors production

Production

- Smoke tests only

---

# Smoke Tests

After deployment verify

- Homepage loads
- Login works
- Database connected
- Redis connected
- Health endpoints healthy
- WebSocket accepts connections

---

# Failure Policy

A release must not proceed if:

- Unit tests fail
- Integration tests fail
- Build fails
- Type checking fails
- Linting fails
- Critical E2E tests fail

---

# Future Testing

Version 2

- Chaos testing
- Property-based testing
- Mutation testing
- Contract testing
- Visual regression testing
- Distributed load testing

---

# Summary

SyncBoard follows a comprehensive testing strategy built on the testing pyramid. Fast unit tests validate business logic, integration tests verify interactions between components, and end-to-end tests ensure that complete user workflows function correctly.

Special attention is given to realtime collaboration, ensuring that WebSocket communication, Yjs synchronization, presence tracking, and notifications remain reliable under concurrent usage. Automated testing within the CI/CD pipeline ensures that every deployment maintains the platform's reliability, security, and overall quality.