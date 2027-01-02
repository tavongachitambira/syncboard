# SyncBoard

A real-time collaborative incident management platform for engineering teams. Create an incident, assign responders, discuss it, move it through its lifecycle to resolution, and keep a complete history of what happened.

> **Status: work in progress.** Authentication, the REST API, the event pipeline and the realtime server are in place; the web app currently covers sign-up, sign-in and a dashboard shell. See [What works today](#what-works-today) for the detail and the [documentation](apps/docs/readme.md) for the design and roadmap.

## What works today

- **Authentication.** Email and password sign-up (creating an organization with you as its owner) and sign-in. Short-lived RS256 access tokens and rotating refresh tokens kept in Redis, both delivered as HttpOnly cookies, with refresh-token reuse detection, an `Origin` check on writes, and per-IP rate limiting on sign-up and sign-in.
- **REST API (`/api/v1`).** Organizations, members and invitations, services, incidents (list with filter, search, sort and pagination; create, safe to repeat with an `Idempotency-Key`; update; resolve; assign; statistics; history replayed from the activity trail), comments, an append-only activity log, notifications, and a dashboard endpoint that composes several reads for one screen.
- **Authorization.** Role-based access (Owner, Admin, Engineer, Viewer) enforced per route, with every query scoped to the caller's organization. See the [permission matrix](apps/docs/architecture/security-design.md).
- **Optimistic locking.** Incident updates carry a `version`; a stale write is rejected with `409 CONFLICT`.
- **Event pipeline.** A change records its domain events in the same transaction (a transactional outbox). A relay publishes them to a Redis Stream; consumers write the audit trail, the dashboard counters and the notifications, and push events to sockets. Failures retry with backoff and are then parked for a person (`/internal/outbox`); a consumer that sees a message twice acts once.
- **Socket server.** Authenticates the connection from the same cookie, joins the caller to their organization room and their own user room, lets them follow incidents (`incident.join`, `incident.leave`), pushes incident events and notifications as the pipeline delivers them, and disconnects the socket when its access token expires or its member is removed. Delivery is best effort: a client catches up through the REST API.
- **Operations.** `/health`, `/ready` (503 while a critical dependency is down or the process is draining), token-protected `/metrics`, graceful shutdown, back pressure, per-user and per-IP rate limits, circuit breakers, optional read replicas and a separate Redis for caches. [`docker/`](docker/README.md) is a reference deployment; it has not been run.
- **Web app.** Next.js app with sign-up, sign-in, route protection and a dashboard placeholder.

Not built yet: invitation emails and acceptance, collaborative notes (Yjs), presence, and the incident UI.

## Tech stack

| Area      | Technology                                                                     |
| --------- | ------------------------------------------------------------------------------ |
| Web       | Next.js 16 (App Router), React 19, Tailwind CSS v4, shadcn/ui, React Hook Form |
| API       | Express 5, Zod 4, `jose` (JWT), `bcryptjs`, Pino                               |
| Real-time | Socket.IO 4 with the Redis adapter                                             |
| Data      | PostgreSQL via Prisma 7, Redis via `ioredis`                                   |
| Messaging | Redis Streams (outbox relay, consumer groups), BullMQ for maintenance jobs     |
| Tooling   | TypeScript, pnpm workspaces, Turborepo, ESLint, Prettier                       |

## Repository layout

```
apps/
  web/       Next.js app
  api/       Express REST API
  socket/    Socket.IO server
  docs/      Product, architecture and engineering docs (ADRs, API design, ...)
packages/
  shared/    Zod schemas, types, constants and error codes used by every app
  db/        Prisma schema, migrations, seed script and client factory
  chassis/   Reusable service building blocks: caches, rate limits, circuit breaker,
             message broker, health and lifecycle (imports no other workspace package)
  ui/        shadcn/ui components and global styles
  eslint-config/, typescript-config/   shared tooling configuration
docker/      Reference deployment: Compose file, Dockerfile, nginx and Redis configs
```

## Getting started

### Prerequisites

- Node.js 22 or newer
- pnpm (the exact version is pinned in `package.json`)
- PostgreSQL 16 and Redis 7, running locally

### Setup

```bash
pnpm install
```

Create the environment files. Each app validates its variables at startup and exits with a clear message if one is missing or invalid.

```bash
cp apps/api/.env.example apps/api/.env
cp apps/socket/.env.example apps/socket/.env
cp packages/db/.env.example packages/db/.env
```

Generate the RS256 key pair used for access tokens (the private key must be PKCS#8, which is what this command produces):

```bash
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out private.pem
openssl rsa -in private.pem -pubout -out public.pem
awk 'NF {sub(/\r/, ""); printf "%s\\n",$0;}' private.pem   # -> JWT_PRIVATE_KEY in apps/api/.env
awk 'NF {sub(/\r/, ""); printf "%s\\n",$0;}' public.pem    # -> JWT_PUBLIC_KEY in apps/api/.env and apps/socket/.env
```

Set `DATABASE_URL` and `REDIS_URL` for your machine, then create the schema and, optionally, demo data:

```bash
pnpm --filter @workspace/db db:migrate
pnpm --filter @workspace/db db:seed
```

### Run

```bash
pnpm dev
```

| App    | URL                   |
| ------ | --------------------- |
| Web    | http://localhost:3000 |
| API    | http://localhost:4000 |
| Socket | http://localhost:4001 |

After seeding, sign in with any of these (password `password123`): `owner@acme.com`, `admin@acme.com`, `engineer@acme.com`, `viewer@acme.com`.

The API runs the background work (the outbox relay, the event consumers and the jobs) inside its own process. To run it apart, set `RUN_WORKERS=false` on the API and start `pnpm --filter @workspace/api dev:worker`, which answers `/health` and `/ready` on port 4002.

### Behind a reverse proxy

Set `TRUST_PROXY` in `apps/api/.env` to the number of proxies in front of the API (for example `1`), so per-IP rate limits apply to each client rather than to the proxy. Set `NEXT_PUBLIC_API_URL=/api/v1` for the web app so it calls the API on the same origin.

## Tests

```bash
pnpm --filter @workspace/chassis test
pnpm --filter @workspace/socket test
pnpm --filter @workspace/api test
```

The API's component tests start the real API and socket server and need a migrated Postgres database whose name ends in `_test` and a Redis database other than 0, given as `TEST_DATABASE_URL` and `TEST_REDIS_URL` (the chassis uses `TEST_REDIS_URL` for its Redis-backed tests). **Both are emptied before every run.** Without them those tests are skipped. See the [testing strategy](apps/docs/architecture/testing-strategy.md#server-side-test-suites).

### End-to-end tests

Playwright drives the web app in a browser; the specs are in `apps/web/tests/e2e`. Install the browser once:

```bash
pnpm --filter web exec playwright install chromium
```

Then, with PostgreSQL and Redis running:

```bash
TEST_DATABASE_URL=postgresql://localhost:5432/syncboard_test \
TEST_REDIS_URL=redis://localhost:6379/15 \
pnpm --filter web test:e2e
```

The two variables follow the same rules as above (a migrated database whose name ends in `_test`, a Redis database other than 0), and **both are emptied before every run**. The run seeds the demo data, builds the web app, and starts its own API (port 4100), socket server (4101) and web app (3100), so `pnpm dev` can stay running. That build has the test addresses compiled into it, so run `pnpm build` again before using `pnpm start`. To use an installed Chrome instead of the downloaded browser, set `PLAYWRIGHT_CHANNEL=chrome`. The report of the last run is in `apps/web/playwright-report`.

## Scripts

Run from the repository root.

| Command          | What it does                    |
| ---------------- | ------------------------------- |
| `pnpm dev`       | Start every app in watch mode   |
| `pnpm build`     | Production build (the web app)  |
| `pnpm typecheck` | Type-check every workspace      |
| `pnpm lint`      | Lint the web app and UI package |
| `pnpm format`    | Format with Prettier            |

Database scripts live in `@workspace/db`: `db:migrate`, `db:deploy`, `db:reset`, `db:studio` and `db:seed` (for example `pnpm --filter @workspace/db db:studio`).

## Documentation

Everything from the product vision to the error-handling conventions is in [`apps/docs`](apps/docs/readme.md). The [design patterns map](apps/docs/architecture/design-patterns.md) shows where each pattern from the Gang of Four catalogue, the system design primer and microservices.io lives in the server code, and where one was left out and why.
