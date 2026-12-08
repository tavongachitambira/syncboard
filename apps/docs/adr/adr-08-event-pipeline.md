# ADR-08: Transactional Outbox, Redis Streams and Idempotent Consumers

**Project:** SyncBoard

**Version:** 1.0

**Status:** Accepted

**Date:** 2026-12

---

# Context

A state change in SyncBoard has consequences beyond the row it writes: an audit record, a dashboard counter, a notification, a revoked session, a push to connected clients. Doing these inside the request would make latency and availability depend on every one of them. Doing them after the request has two failure modes:

- **Lost event.** The change commits, the process dies before publishing, and nothing ever hears of it.
- **Phantom event.** The event is published, the transaction rolls back, and listeners act on something that did not happen.

Both come from writing to two systems (Postgres and a broker) with no transaction across them. The request path must also not call other parts of the system directly (they run as separate processes).

---

# Decision

1. **Transactional outbox.** `UnitOfWork.run()` writes each domain event to the `OutboxEvent` table in the same Postgres transaction as the change. Committed change and recorded event succeed or fail together. After the commit, in-process observers (`EventBus`) are told.
2. **Polling publisher.** A relay (`messaging/relay.ts`) selects due, unpublished rows with `FOR UPDATE SKIP LOCKED`, publishes them to the Redis stream `syncboard.events` and marks them published. Several relays can run. A publish that fails is retried later (`nextAttemptAt`, with backoff); an event that fails `OUTBOX_MAX_ATTEMPTS` times is parked (`deadAt`) for a person to look at. The relay stops publishing while any consumer group is more than `EVENT_STREAM_HIGH_WATERMARK` entries behind (back pressure).
3. **One stream, one consumer group per reaction.** `audit`, `stats`, `notifications`, `sessions` and `socket-gateway` each see every event. Instances of one service share a group, so each event is handled once per group. A message that is delivered `maxDeliveries` times without being acknowledged moves to `syncboard.events.dlq`.
4. **Idempotent consumers.** The stream is at-least-once, so consumers must tolerate repeats. A consumer inserts `(consumer, messageId)` into `ProcessedMessage` in the same transaction as its effects; a repeat finds the row and is skipped (`IdempotentConsumer`, a Template Method).
5. **Commutative read model.** The stats consumer moves counters by +1 and −1 deltas, so a reordered event converges on the same totals.
6. **Typed, versioned events.** `packages/shared/src/events/schemas.ts` defines the 22 event types and their envelope. `tests/contract/events-v1.json` freezes one fixture per type; the contract test fails if a producer's change would break a consumer's parser. The visitor over event types makes adding a type a compile error until every visitor decides what to do with it.
7. **Trace context travels with the event.** The request's W3C `traceparent` is stored on the outbox row and restored by consumers, so one trace follows a change through the pipeline.

Delivery guarantees, stated plainly:

| Path                       | Guarantee                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Change → outbox            | Atomic with the change.                                                                                                                                                                                                                                                                                                                                           |
| Outbox → stream            | At-least-once. A crash between publishing and marking published republishes.                                                                                                                                                                                                                                                                                      |
| Stream → consumer effects  | Effectively once, through the dedupe ledger.                                                                                                                                                                                                                                                                                                                      |
| Stream → connected sockets | Best effort. The bridge handles each event at least once, so a crash after a push can push it again (every message carries its `eventId` for clients to drop a repeat). Only sockets connected at that moment receive it, and the `socket-gateway` group starts at the end of the stream, so earlier events are never replayed. A client catches up through REST. |
| Ordering                   | Stream order per publish, not guaranteed across retries; consumers must not rely on it.                                                                                                                                                                                                                                                                           |

The pipeline's health is a **non-critical** readiness check (`messaging/pipeline-health.ts`): an old unpublished event, a parked event or a consumer backlog marks the instance degraded and raises a metric, but does not take it out of rotation, because requests are still served and events wait safely in Postgres.

---

# Alternatives Considered

## Publish directly after commit

Rejected: the lost-event failure above, and no record to retry from.

## Publish before commit

Rejected: the phantom-event failure above.

## Postgres LISTEN/NOTIFY

Rejected: notifications are not stored, so a listener that is down misses them, and payloads are limited to 8000 bytes.

## Kafka or RabbitMQ

Rejected for now (see ADR-06): far more to operate than Redis, which already runs for other reasons. Redis Streams provide consumer groups, acknowledgements, pending-entry claiming and bounded replay, which is what is used here. Revisit if events need to be consumed by other services with long retention.

## Transaction log tailing (Debezium)

Rejected: it needs logical replication and a connector to run; polling an indexed table gives the same guarantee at this load for about half a second of latency.

## BullMQ for events

Rejected: a job is processed by one worker, but each event must reach several independent reactions. BullMQ stays for scheduled maintenance tasks.

---

# Consequences

**Positive**

- No event is lost to a crash and none describes a rolled-back change.
- Slow or failing consumers cannot slow or fail requests.
- A new reaction is a new consumer group and visitor, with no change to the code that emits events.
- The outbox is a record for its retention period (`OUTBOX_RETENTION_DAYS`, default 7): after losing Redis, events can be republished by clearing `publishedAt` on the rows, and consumers skip what they already did.

**Negative**

- Latency: an event is delivered after the next poll (`OUTBOX_POLL_INTERVAL_MS`, 500 ms by default).
- Two clean-up jobs (outbox, dedupe ledger) must run, or both tables grow without bound.
- Consumers must be written for repeats and reordering.
- The idempotency of a consumer covers its database effects. A side effect outside the transaction (an external call) needs its own idempotency key.
- The read model (`IncidentStat`) can drift if a consumer has a bug. A maintenance job detects and reports drift; nothing repairs it automatically.
