# ADR-07: Two Redis Roles — Durable and Cache

**Project:** SyncBoard

**Version:** 1.0

**Status:** Accepted

**Date:** 2026-12

---

# Context

ADR-06 introduced Redis for presence, pub/sub, rate limiting and the refresh-token registry, treated it as ephemeral, and recommended an `allkeys-lru` eviction policy for the single instance.

Since then Redis also holds data that must not be evicted:

- the **event stream** (`syncboard.events`), its consumer groups and the dead-letter stream (ADR-08),
- **BullMQ queues** for maintenance tasks,
- **refresh tokens** (`refresh:{userId}:{jti}`), whose loss silently logs users out or, worse, makes a revoked token valid again,
- **idempotency keys** (`idem:*`) and **rate-limit counters** (`rl:*`), where early eviction weakens a guarantee,
- the **service registry** heartbeats.

It also holds **caches** (`cache:{namespace}:{key}`): the service catalogue, the member list, the organization record and the dashboard. Caches are the one kind of data that should be evicted under memory pressure, and the only kind that is cheap to lose.

`maxmemory-policy` is a setting of the whole Redis instance, not of a key prefix or a logical database. One instance cannot both evict caches and never evict streams.

---

# Decision

SyncBoard runs **two Redis roles**:

| Role                      | Setting                     | Policy        | Persistence                 | Holds                                                                                                                |
| ------------------------- | --------------------------- | ------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Durable (`REDIS_URL`)     | `docker/redis/durable.conf` | `noeviction`  | AOF, `appendfsync everysec` | event stream and dead-letter stream, BullMQ, refresh tokens, idempotency keys, rate-limit counters, service registry |
| Cache (`CACHE_REDIS_URL`) | `docker/redis/cache.conf`   | `allkeys-lru` | none                        | `cache:*` only                                                                                                       |

In the API, `lib/redis.ts` exports `redis` (durable) and `cacheRedis`. Without `CACHE_REDIS_URL`, `cacheRedis` is the durable connection: that is the development default and keeps a one-Redis setup working. **In production, set `CACHE_REDIS_URL`.** Sharing one instance means choosing between evicting streams and refresh tokens (`allkeys-lru`) or never evicting caches (`noeviction`, so a full instance fails writes).

When the cache Redis is a separate instance, the API treats it as an optimisation, never a dependency:

- its connection fails commands immediately while it is down (no offline queue, one retry), so an outage costs a cache miss rather than a stalled request,
- every cache is wrapped in a `ResilientCache` with a circuit breaker (`lib/infrastructure.ts`): when the breaker is open, reads are misses and writes are no-ops,
- every cached value has a TTL, so memory is bounded even without eviction.

The durable Redis is kept from filling by bounding what goes into it: the stream is trimmed approximately to `EVENT_STREAM_MAX_LEN`, the outbox relay stops publishing while a consumer group is behind `EVENT_STREAM_HIGH_WATERMARK` entries, and idempotency and rate-limit keys expire.

This supersedes the `allkeys-lru` recommendation in ADR-06's notes. The rest of ADR-06 stands, with one refinement: **the outbox in Postgres, not Redis, is the record of events.** Redis is the transport, so losing the durable Redis loses in-flight stream entries, queued jobs and refresh tokens, not events (they can be republished from the outbox; ADR-08).

---

# Alternatives Considered

## One Redis with `allkeys-lru` (ADR-06's note)

Rejected: under memory pressure Redis would evict stream entries and consumer-group state, queued jobs and refresh tokens, dropping events and sessions without any error.

## One Redis with `volatile-lru`

Evicts only keys that have a TTL. Rejected: refresh tokens, idempotency keys, rate-limit counters and registry entries all have TTLs, so they would be evicted before the caches that exist to be evicted.

## Logical databases (`db 0`, `db 1`) on one instance

Rejected: logical databases share one `maxmemory` and one policy, so they separate keys, not eviction.

## Memcached for caches

Rejected: it would add a second kind of server to operate with nothing gained over a second Redis, which the team already runs and monitors.

## In-process caches

Rejected for shared data: each instance would hold its own copy, so a write on one instance leaves stale reads on the others until expiry. (An in-memory cache backs the chassis tests.)

---

# Consequences

**Positive**

- Eviction and durability are each configured for the data they apply to.
- A cache outage degrades latency and database load, not correctness.
- The durable Redis can be sized for streams and tokens alone, and monitored for any growth (`used_memory`, stream length, consumer lag).

**Negative**

- Two Redis deployments to run, secure (`requirepass`, private network, TLS where supported) and monitor.
- Cache invalidation is a write to the cache Redis; during its outage nothing is invalidated, so values cached before the outage may be served after it returns until their TTL expires. TTLs are short for this reason: 15 seconds (dashboard) to two minutes (organization).
- With a single shared Redis (the development default) none of this isolation exists.

---

# Notes

`docker/compose.yaml` runs both roles with the two configuration files. The configuration files were checked by starting a real `redis-server` with each and reading the settings back; the compose stack itself has not been run.
