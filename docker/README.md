# Reference deployment

How the server side is meant to be run in production: a reverse proxy in front
of API, worker and socket processes, a durable Redis for events and queues, and
a separate Redis for caches. It is a starting point to adapt, **not a tested
deployment**.

| File                 | What it is                                                                      |
| -------------------- | ------------------------------------------------------------------------------- |
| `compose.yaml`       | Postgres, two Redis, one-shot migrations, 2 API replicas, worker, socket, nginx |
| `Dockerfile`         | Targets `api` (also the worker), `socket` and `migrate`                         |
| `nginx.conf`         | `/api/` to the API, `/socket` to the socket server, WebSocket upgrades          |
| `redis/durable.conf` | `noeviction` and AOF, for the event stream, queues and refresh tokens           |
| `redis/cache.conf`   | `allkeys-lru`, no persistence, for caches only                                  |
| `.env.example`       | The three values `compose.yaml` itself reads                                    |
| `../.dockerignore`   | Keeps `node_modules`, `.git` and secrets out of the build context               |

## What has and has not been checked

Checked, without a Docker daemon:

- `compose.yaml` resolves with `docker compose config` (schema, interpolation,
  anchors, `depends_on`).
- `nginx.conf` parses with context and argument checks (`crossplane`).
- Both Redis configs start a real `redis-server` 7, and `CONFIG GET` returns
  the policies and persistence they set.

**Not checked:** the `Dockerfile` has never been built, the stack has never
been started, and nginx has never proxied a request. In particular unproven:
the `pnpm install --filter` line in the Dockerfile (including `prisma generate`
and the engine download), the migrate service, how a PEM key in an `env_file`
survives compose's quoting rules, and WebSocket upgrades through nginx. Expect
to fix small things on the first run.

## Run

```bash
cp apps/api/.env.example apps/api/.env       # keys: see the comments in the file
cp apps/socket/.env.example apps/socket/.env
cp docker/.env.example docker/.env           # passwords and INTERNAL_TOKEN
docker compose -f docker/compose.yaml --env-file docker/.env up --build
```

The stack answers on `http://localhost:8080` (`/api/v1/...`, `/socket`). The
compose file overrides hostnames, `TRUST_PROXY`, the Redis URLs and
`RUN_WORKERS`; everything else comes from the two `.env` files. Set `WEB_URL`
to the origin the web app is served from. The web app is not part of this
stack.

## How the pieces scale

- **API:** stateless; raise `replicas`, then reload nginx (it resolves `api`
  once, at start). Open-source nginx has no active health checks: it learns
  that an instance is shedding load (503) or gone (connection refused) from the
  request itself and tries the other one. `/ready` is for orchestrators and
  load balancers that probe; set `DRAIN_DELAY_MS` so they see it fail before
  the process stops accepting connections.
- **Worker:** the outbox relay, the event consumers and the job workers.
  Several are meant to be safe: the relay claims rows with
  `FOR UPDATE SKIP LOCKED`, consumers share a consumer group, and the dedupe
  ledger makes redelivery harmless. One test runs a standalone worker
  (`src/worker.ts`, started with `node --import tsx`, not from this image) beside
  an API process that does the same work, and checks that every event still has
  each effect exactly once. Beyond that pair, and under heavier contention for
  the relay's rows, it is design, not something a test has shown.
- **Socket:** instances share rooms through the Redis adapter. They also share
  one consumer group, so each event is handled by one instance, which emits to
  the room across all of them. The compose file runs one, and so do the tests;
  before running several, put sticky sessions in front of them (ADR-03), because
  Socket.IO's polling fallback needs consecutive requests to reach the same
  instance.
- **Postgres:** the compose file runs one. With replicas, set
  `DATABASE_REPLICA_URLS` on the API; reads that tolerate lag use them.
- **Redis:** `redis` must keep `noeviction` and AOF. Losing `redis-cache` costs
  cache misses only (the API's circuit breaker turns its outage into misses).

TLS, secrets management, backups and log shipping are left to the platform.
