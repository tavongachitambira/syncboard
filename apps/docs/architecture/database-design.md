

# 10 - Database Design

**Project:** SyncBoard

**Version:** 1.0

**Status:** Draft

---

# Purpose

This document describes the logical and physical database design for SyncBoard.

It explains:

* Entity relationships
* Table responsibilities
* Primary and foreign keys
* Indexing strategy
* Constraints
* Data ownership
* Performance considerations

The database is implemented using **PostgreSQL** with **Prisma ORM**.

---

# Database Philosophy

The database should reflect the **business domain**, not the UI.

Design goals:

* Normalize business data.
* Preserve audit history.
* Support real-time collaboration.
* Prevent cross-organization access.
* Optimize common query patterns.
* Allow future expansion without destructive migrations.

---

# Storage Technologies

| Data                   | Storage              |
| ---------------------- | -------------------- |
| Business Data          | PostgreSQL           |
| Realtime Presence      | Redis                |
| CRDT Operations        | PostgreSQL           |
| Yjs Snapshot           | PostgreSQL (`BYTEA`) |
| Files (Future)         | Object Storage       |
| Refresh Token Registry | Redis                |
| Domain Events          | PostgreSQL outbox, then a Redis Stream (ADR-08) |
| Audit Trail            | PostgreSQL           |
| Dashboard Counters     | PostgreSQL           |
| Caches                 | Redis (a separate instance when `CACHE_REDIS_URL` is set, ADR-07) |

---

# Entity Relationship Diagram

```text
Organization
│
├── Members
├── Services
├── Invitations
├── API Keys
├── AuditLog
├── IncidentStat
│
└── Incidents
      │
      ├── Comments
      ├── Activities
      ├── Operations
      ├── IncidentDocument
      └── Notifications

OutboxEvent, ProcessedMessage, SagaInstance
(infrastructure tables: no foreign keys)
```

---

# Table: Organization

## Purpose

Represents a customer workspace.

### Primary Key

```text
id UUID
```

### Relationships

```
1 → Many Members

1 → Many Services

1 → Many Incidents
```

### Constraints

* Slug must be unique.
* Organization cannot be deleted while billing is active (future).

---

# Table: User

Represents an authenticated account.

> **Future Note:** If we support multiple organizations, introduce a `Membership` table. Until then, `User.organizationId` is acceptable and keeps the MVP simpler.

Fields:

* id
* email
* passwordHash
* displayName
* avatarUrl
* role
* organizationId

Indexes:

```text
email UNIQUE

organizationId

(role, organizationId)
```

---

# Table: Service

Represents an application or operational service.

Fields:

* id
* organizationId
* name
* description
* ownerId
* createdAt
* updatedAt

Relationships:

```
Organization

1 ---- *

Service

Service

1 ---- *

Incident
```

Indexes:

```text
organizationId

(organizationId, name)
```

---

# Table: Incident

Represents a production incident.

Core Fields

```text
id

organizationId

serviceId

title

severity

status

createdAt

updatedAt

resolvedAt

version
```

Relationships

```
Organization

1 → *

Incident

Service

1 → *

Incident
```

Indexes

```text
organizationId

serviceId

status

severity

updatedAt

(organizationId, status)

(serviceId, status)
```

---

# Table: Assignment

Rather than storing assignments in a single nullable column, use a join table.

```
Incident

* ---- *

User
```

Fields

```
incidentId

userId

assignedAt
```

Composite Key

```
incidentId + userId
```

This prevents duplicate assignments and naturally supports multiple assignees.

---

# Table: Comment

Stores threaded discussions.

Fields

```
id

incidentId

authorId

content

createdAt
```

Indexes

```
incidentId

(authorId, createdAt)
```

Comments are immutable after creation except for edits (future).

---

# Table: Activity

Represents the business audit trail.

Fields

```
id

incidentId

actorId

type

payload JSONB

createdAt
```

Examples

```
Incident Created

Status Changed

Assigned User

Severity Changed

Resolved
```

Activities are append-only.

They should never be updated or deleted.

---

# Table: IncidentDocument

Stores the latest Yjs snapshot.

Fields

```
incidentId

snapshot BYTEA

version

updatedAt
```

Only one document exists per incident.

Historical edits are reconstructed from `Operation`.

---

# Table: Operation

Stores collaborative editing operations.

Fields

```
id

incidentId

authorId

messageId

type

payload BYTEA

state

createdAt
```

Purpose

* Replay document state
* Conflict recovery
* Offline synchronization
* Audit

`payload` is `BYTEA`, not `JSONB` — it stores the raw binary Yjs update (`Uint8Array`) produced by the CRDT, not structured JSON. This differs from `Activity.payload`, which is `JSONB` because activity details are genuinely structured, variable-shape data.

Indexes

```text
incidentId

(incidentId, createdAt)

messageId UNIQUE
```

---

# Table: Invitation

Fields

```
id

organizationId

email

role

token

expiresAt

acceptedAt
```

Rules

* Token unique.
* Expires automatically.
* Single use.

---

# Table: APIKey

Fields

```
id

organizationId

name

hashedSecret

createdAt

lastUsedAt

revokedAt
```

Never store plaintext API secrets.

---

# Table: Notification

Represents an in-app notification delivered to a member. Referenced throughout this document (the "Create Incident" transaction below, `realtime-architecture.md`'s notification flow) but previously undefined here — added to close that gap.

Fields

```
id

organizationId

recipientId

type

payload JSONB

status

createdAt

readAt
```

`type` maps to the `NotificationType` enumeration (e.g. `ASSIGNMENT`, `INCIDENT_CREATED`, `MENTION` (future)).

`status` maps to `NotificationStatus`: `UNREAD` → `READ` → `ARCHIVED`, matching the lifecycle defined in `domain-model.md`.

`payload` is `JSONB` — its shape varies by `type` (e.g. an assignment notification carries `incidentId` and `assignedById`; an incident-created notification carries `incidentId` and `severity`).

Indexes

```text
recipientId

(recipientId, status)

(recipientId, createdAt)
```

Notifications belong to exactly one recipient and are deleted when the recipient (or their organization) is deleted.

---

# Table: OutboxEvent

Holds every domain event until it has been published to the event stream (ADR-08). A service writes an event here in the same transaction as the change it describes, so an event exists if and only if the change committed. A relay publishes the rows afterwards.

Fields

```
id

type

organizationId

aggregateType

aggregateId

actorId (nullable)

payload JSONB

traceparent (nullable)

occurredAt

publishedAt (nullable)

attempts

nextAttemptAt (nullable)

lastError (nullable)

deadAt (nullable)
```

`traceparent` is the W3C trace context of the request that caused the event, so the reactions to it can be found under the same trace id.

A row is pending while `publishedAt` and `deadAt` are both null. The relay claims pending rows with `FOR UPDATE SKIP LOCKED`, publishes them in `occurredAt` order and sets `publishedAt`. A failed publish increments `attempts` and sets `nextAttemptAt` (with backoff) and `lastError`. After `OUTBOX_MAX_ATTEMPTS` attempts the row is parked: `deadAt` is set and the relay leaves it alone until `POST /internal/outbox/{eventId}/retry` clears it.

Indexes

```text
(publishedAt, deadAt, nextAttemptAt, occurredAt)    -- the relay's poll

(aggregateType, aggregateId, occurredAt)            -- the events of one aggregate
```

There are no foreign keys: the table is infrastructure, and an event about a row that was deleted since must still be deliverable. Published rows are deleted after `OUTBOX_RETENTION_DAYS` (7) by the `outbox-cleanup` job; parked rows are kept, because a person has to look at them.

---

# Table: ProcessedMessage

The ledger that makes consumers idempotent. The event stream delivers a message at least once, so a consumer records `(consumer, messageId)` in the same transaction as its own writes; a redelivered message finds the row and does nothing.

Fields

```
consumer

messageId

processedAt
```

Primary key `(consumer, messageId)`. Index on `processedAt` for the `processed-message-cleanup` job, which deletes rows older than the outbox retention (a message cannot be redelivered after that long). No foreign keys.

---

# Table: AuditLog

An append-only record of what happened, written by the audit consumer, one row per domain event it understands.

Fields

```
id

organizationId

actorId (nullable)

action

resourceType

resourceId

metadata JSONB

traceId (nullable)

occurredAt

recordedAt
```

`id` is the event's id, so one event can never produce two rows, whatever the ledger says. `action` is the event type (for example `incident.created`). `occurredAt` is when it happened and `recordedAt` when the row was written; the difference is the pipeline's lag. `metadata` holds identifiers and what changed, never content such as comment text or email addresses.

Indexes

```text
(organizationId, occurredAt DESC)

(resourceType, resourceId, occurredAt)
```

Rows are never updated or deleted individually; they go when their organization is deleted. Nothing in the API reads the table yet.

---

# Table: IncidentStat

A read model: the counters behind the incident statistics and the dashboard, so they do not need `COUNT(*)` over the incidents table on every page load.

Fields

```
organizationId

dimension

key

count

updatedAt
```

Primary key `(organizationId, dimension, key)`. Two dimensions exist: `status` (the key is an `IncidentStatus`) and `active_severity` (the key is a `Severity`, counted over incidents that are not resolved).

The stats consumer adds or subtracts one per event. Increments commute, so the order of redelivery does not matter, and the ledger applies each event once. The `Incident` table stays the source of truth: the `stats-drift-check` job compares the two every 15 minutes while no event is in flight and reports differences in `incident_stats_drift_cells`. It detects drift; it does not repair it. A count below zero is read as zero.

---

# Table: SagaInstance

The progress record of an orchestrated saga (today only registering an organization). The orchestrator writes the row before each step, so a process that dies half way leaves a record the recovery job can act on.

Fields

```
id

type

state

step

params JSONB

attempts

lastError (nullable)

createdAt

updatedAt
```

`state` maps to `SagaState`: `RUNNING`, `COMPLETED`, `COMPENSATING`, `COMPENSATED` or `FAILED` (compensation gave up and a person must look). `step` is the number of steps started, so compensation knows where to walk back from. `params` holds only what undoing needs (for the registration saga, the new organization's and owner's ids, never a password or a hash).

Index `(state, updatedAt)` serves the `saga-recovery` job, which runs every minute and rolls back sagas that have stopped moving for two minutes. Rows are kept after they finish; there is no cleanup job yet. No foreign keys.

---

# Future Billing Tables

These remain largely as you designed them:

* Subscription
* BillingEvent

They should be isolated from the core incident domain.

---

# Cascade Rules

| Parent       | Child        | Action                               |
| ------------ | ------------ | ------------------------------------ |
| Organization | Services     | Cascade                              |
| Organization | Members      | Cascade                              |
| Organization | Incidents    | Cascade                              |
| Organization | Notifications| Cascade                              |
| Organization | AuditLog     | Cascade                              |
| Organization | IncidentStat | Cascade                              |
| Incident     | Comments     | Cascade                              |
| Incident     | Activities   | Cascade                              |
| Incident     | Operations   | Cascade                              |
| Incident     | Document     | Cascade                              |
| Service      | Incidents    | Restrict (or reassign before delete) |

---

# Indexing Strategy

Primary read patterns:

* Dashboard: incidents by organization and status.
* Service page: incidents by service.
* User view: incidents assigned to a member.
* Timeline: activities by incident.
* Collaboration: operations by incident ordered by creation time.
* Event relay: pending outbox rows, oldest first.
* Audit: entries by organization or by resource, newest first.

Representative indexes:

```text
Incident(organizationId, status)
Incident(serviceId, status)
Assignment(userId)
Activity(incidentId, createdAt)
Operation(incidentId, createdAt)
Comment(incidentId, createdAt)
OutboxEvent(publishedAt, deadAt, nextAttemptAt, occurredAt)
AuditLog(organizationId, occurredAt DESC)
AuditLog(resourceType, resourceId, occurredAt)
SagaInstance(state, updatedAt)
```

---

# Transactions

Use database transactions for operations that modify multiple business entities.

Examples:

**Create Incident**

1. Insert Incident
2. Insert Assignments
3. Insert Activity
4. Insert OutboxEvent(s)

Commit only if all succeed.

Notifications are not part of this transaction. The notification consumer creates them when it handles events such as `incident.created` and assignments, in a transaction of its own, so a slow or failing notification can never roll back an incident. The same holds for the audit entry and the dashboard counters.

**Handling an event** (every consumer)

1. Insert `(consumer, messageId)` into `ProcessedMessage`, skipping if it exists. If it existed, stop: the message was already handled.
2. Write the consumer's own rows.

Commit both together, so a failure after step 1 rolls the ledger row back and the retry starts clean.

---

# Optimistic Concurrency

Incidents include a `version` field.

On update:

1. Read current version.
2. Compare with client version.
3. Reject stale updates.
4. Increment version on success.

This protects structured fields such as status and severity. Collaborative notes are handled by Yjs rather than optimistic locking.

---

# Soft vs Hard Deletes

| Entity       | Strategy                        |
| ------------ | ------------------------------- |
| Incident     | Hard delete (admin only, V2)    |
| Activity     | Never delete                    |
| Operation    | Never delete                    |
| Comment      | Hard delete (future moderation) |
| API Key      | Revoke instead of delete        |
| OutboxEvent  | Published rows deleted after 7 days; parked rows kept |
| ProcessedMessage | Deleted after the same retention |
| AuditLog     | Never deleted (removed with its organization) |
| IncidentStat | Rewritten by consumers, never deleted individually |
| SagaInstance | Kept (no cleanup job yet)       |
| Organization | Archive (future)                |

---

# Security Considerations

Every business table contains an `organizationId` directly or is reachable through a parent that does.

Every query must be scoped by organization.

This prevents accidental cross-tenant access.

---

# Migration Strategy

1. Create enums.
2. Create core tables.
3. Create relationship tables.
4. Add indexes.
5. Seed default roles and demo data.
6. Run integration tests.

---

# Mapping to Prisma

> **Check against your actual `schema.prisma`:** this table assumes the existing model is spelled `Organization` (matching every other reference to it in this document and across all other docs). If your real schema already has a model literally named `Organisation`, that's a genuine naming drift worth resolving deliberately — either rename the model or rename this row — rather than letting `organizationId` foreign keys point at an `Organisation` model.

| Domain Entity    | Prisma Model               |
| ---------------- | -------------------------- |
| Organization     | `Organization`             |
| User             | `User`                     |
| Service          | `Service` *(new)*          |
| Incident         | `Incident`                 |
| Assignment       | `Assignment` *(new)*       |
| Comment          | `Comment` *(new)*          |
| Activity         | `Activity` *(new)*         |
| IncidentDocument | `IncidentDocument` *(new)* |
| Operation        | `Operation`                |
| Invitation       | `Invitation` *(new)*       |
| APIKey           | `ApiKey` *(new)*           |
| Notification     | `Notification` *(new)*     |
| Domain event     | `OutboxEvent` *(new)*      |
| Consumer ledger  | `ProcessedMessage` *(new)* |
| Audit entry      | `AuditLog` *(new)*         |
| Dashboard counter| `IncidentStat` *(new)*     |
| Saga progress    | `SagaInstance` *(new)*     |
| Subscription     | `Subscription`             |
| BillingEvent     | `BillingEvent`             |

---

# Summary

The database design mirrors the business domain rather than the user interface. Each table has a single responsibility, relationships follow aggregate boundaries, and indexing is driven by expected query patterns. The design supports real-time collaboration, preserves audit history, and leaves room for future capabilities such as multi-organization membership, analytics, and billing without requiring a fundamental redesign.

---

