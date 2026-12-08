# 11 - API Design

**Project:** SyncBoard

**Version:** 1.0

**Status:** Draft

---

# Purpose

This document defines the HTTP API exposed by SyncBoard.

It specifies:

- REST endpoints
- Authentication
- Authorization
- Request/Response contracts
- Error handling
- Versioning
- Idempotency
- API conventions

The API is designed to serve:

- Web Application
- External Integrations
- Monitoring Systems
- Future Mobile Applications

---

# API Design Principles

The SyncBoard API follows these principles:

- RESTful resource design
- Stateless requests
- JSON request/response bodies
- Predictable URLs
- Consistent error format
- Versioned endpoints
- Idempotent operations where appropriate

---

# Base URL

Development

```
http://localhost:4000/api/v1
```

Production

```
https://api.syncboard.com/api/v1
```

The `/api/v1` prefix is part of the application mount; the reverse proxy must not strip it.

---

# Authentication

Two authentication mechanisms are supported.

## User Authentication

```
JWT (RS256), delivered as HttpOnly cookies (`access_token`, `refresh_token`)
```

Used by:

- Web Application

Wire values for enumerations (`status`, `severity`, roles) are SCREAMING_SNAKE_CASE, matching the Prisma enums.

Access tokens are short-lived (15 minutes) and verified statelessly. Refresh tokens are long-lived (7 days) and exchanged for a new access token via `/auth/refresh`.

---

## API Authentication

```
Authorization: Bearer <API_KEY>
```

Used by:

- Monitoring Systems
- CI/CD
- External Integrations

---

# Response Format

Successful response

```json
{
  "success": true,
  "data": {}
}
```

---

Failure response

```json
{
  "success": false,
  "error": {
    "code": "INCIDENT_NOT_FOUND",
    "message": "Incident does not exist."
  }
}
```

---

Validation error

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Validation failed.",
    "details": {
      "title": "Required",
      "severity": "Invalid value"
    }
  }
}
```

---

# Headers

| Header | Direction | Meaning |
|--------|-----------|---------|
| `X-Request-ID` | Request and response | Correlation id. The server echoes a valid one from the caller and makes one up otherwise; quote it when reporting a problem. |
| `traceparent` | Request | W3C trace context. A valid one is continued, so a caller's trace id appears in the server's logs. |
| `Idempotency-Key` | Request | Makes `POST /incidents` safe to repeat (see [Idempotency](#idempotency)). |
| `Idempotent-Replayed` | Response | `true` when the response is the stored answer to an earlier request with the same key. |
| `X-Consistency` | Request | `strong` asks for the freshest data: reads go to the primary database instead of a replica, and the dashboard skips its cache. The default is `eventual`. |
| `Retry-After` | Response | Seconds to wait before retrying. Sent with 429, with 409 `REQUEST_IN_PROGRESS` and with 503. |
| `Cache-Control` | Response | `no-store` on every `/api/v1` response, so nothing authenticated is cached by a browser or a proxy. |

---

# HTTP Status Codes

| Code | Meaning |
|-------|----------|
|200|Success|
|201|Created|
|204|No Content|
|400|Validation Error|
|401|Unauthorized|
|403|Forbidden|
|404|Not Found|
|409|Conflict|
|422|Unprocessable Entity|
|429|Rate Limited|
|500|Internal Error|
|503|Service Unavailable (the server is shedding load or a dependency is down; see `Retry-After`)|

---

# API Versioning

```
/api/v1
```

Future

```
/api/v2
```

Breaking changes require a new version.

---

# Resource Overview

```
Authentication

Organizations

Members

Services

Incidents

Assignments

Comments

Activities

Notifications

Dashboard

API Keys
```

---

# Authentication Endpoints

## Register

POST

```
/auth/register
```

Request

```json
{
  "email": "john@example.com",
  "password": "********",
  "displayName": "John",
  "organizationName": "Acme Inc"
}
```

Response

```json
{
  "success": true,
  "data": {
    "user": {},
    "organization": {}
  }
}
```

Creates the organization and its Owner in one transaction, sets both token cookies, and returns `201`. Returns `409 EMAIL_TAKEN` if the email exists.

---

## Login

POST

```
/auth/login
```

Request: `{ "email", "password" }`. Sets both token cookies and returns `{ user, organization }`. Returns `401 INVALID_CREDENTIALS` for an unknown email or wrong password (identical response and timing).

---

## Logout

POST

```
/auth/logout
```

Deletes the refresh-token registry entry and clears both cookies.

---

## Refresh

POST

```
/auth/refresh
```

Exchanges a valid, unrevoked refresh token cookie for a new token pair (the refresh token is rotated). Returns `401` with `MISSING_TOKEN`, `INVALID_TOKEN`, or `REFRESH_TOKEN_REVOKED` if the token is missing, malformed, or revoked or reused.

---

## Current User

GET

```
/auth/me
```

Requires a valid access token. Returns `{ user, organization }`.

---

# Organization Endpoints

## Get Organization

GET

```
/organizations/current
```

---

## Update Organization

PATCH

```
/organizations/current
```

---

# Member Endpoints

## List Members

GET

```
/members
```

---

## Invite Member

POST

```
/members/invite
```

---

## Remove Member

DELETE

```
/members/{memberId}
```

---

## Update Role

PATCH

```
/members/{memberId}/role
```

---

# Service Endpoints

## List Services

GET

```
/services
```

---

## Create Service

POST

```
/services
```

Request

```json
{
  "name": "Payments API",
  "description": "Handles payment processing"
}
```

---

## Update Service

PATCH

```
/services/{serviceId}
```

---

## Delete Service

DELETE

```
/services/{serviceId}
```

---

# Incident Endpoints

## List Incidents

GET

```
/incidents
```

Query Parameters

```
status

severity

serviceId

assignee

page

limit
```

---

## Get Incident

GET

```
/incidents/{incidentId}
```

---

## Incident Statistics

GET

```
/incidents/stats
```

Counts for the caller's organization, read from counters kept up to date by an event consumer rather than counted from the incidents table on every call. They trail a change by the time its event takes to reach the consumer; the relay polls the outbox every 500 ms by default.

```json
{
  "success": true,
  "data": {
    "total": 12,
    "active": 5,
    "byStatus": { "OPEN": 2, "INVESTIGATING": 2, "MITIGATING": 1, "RESOLVED": 7 },
    "activeBySeverity": { "CRITICAL": 1, "HIGH": 2, "MEDIUM": 2, "LOW": 0 }
  }
}
```

---

## Incident History

GET

```
/incidents/{incidentId}/history
```

The incident's timeline, derived by replaying its activity trail: the state of the incident after each step. The incident row stays the source of truth; the replay is also compared with it, so a change that was made without being recorded shows up.

```json
{
  "success": true,
  "data": {
    "timeline": [
      {
        "activityId": "...",
        "type": "INCIDENT_CREATED",
        "actorId": "...",
        "at": "2026-12-01T10:00:00.000Z",
        "state": {
          "title": "Payments API timeout",
          "severity": "CRITICAL",
          "status": "OPEN",
          "assigneeIds": []
        }
      }
    ],
    "consistent": true,
    "differences": []
  }
}
```

`consistent` is `false` when replaying the trail does not reproduce the stored incident (`differences` names the fields), and `null` when the trail cannot be replayed, for example for an incident created before the trail recorded everything needed.

---

## Create Incident

POST

```
/incidents
```

Send an `Idempotency-Key` header to make this safe to repeat (see [Idempotency](#idempotency)).

Request

```json
{
  "title": "Payments API timeout",
  "severity": "CRITICAL",
  "serviceId": "...",
  "assignees": [
    "...",
    "..."
  ]
}
```

---

## Update Incident

PATCH

```
/incidents/{incidentId}
```

Supported updates

- Status
- Severity
- Title
- Description

---

## Resolve Incident

POST

```
/incidents/{incidentId}/resolve
```

---

# Assignment Endpoints

## Assign User

POST

```
/incidents/{incidentId}/assignments
```

---

## Remove Assignment

DELETE

```
/incidents/{incidentId}/assignments/{memberId}
```

---

# Comment Endpoints

## List Comments

GET

```
/incidents/{incidentId}/comments
```

---

## Create Comment

POST

```
/incidents/{incidentId}/comments
```

---

## Update Comment

PATCH

```
/comments/{commentId}
```

---

## Delete Comment

DELETE

```
/comments/{commentId}
```

---

# Activity Endpoints

## Get Timeline

GET

```
/incidents/{incidentId}/activities
```

Activities are read-only.

---

# Notification Endpoints

## List Notifications

GET

```
/notifications
```

The caller's own notifications, newest first. Query parameters: `status` (`UNREAD`, `READ` or `ARCHIVED`), `page`, `limit`.

---

## Mark Read

PATCH

```
/notifications/{notificationId}
```

With no body the notification is marked `READ`. A body of `{ "status": "ARCHIVED" }` archives it. A notification that belongs to someone else answers 404.

---

## Mark All Read

POST

```
/notifications/read-all
```

Responds with `{ "success": true, "data": { "updated": 3 } }`.

---

# API Key Endpoints

## List Keys

GET

```
/api-keys
```

---

## Create Key

POST

```
/api-keys
```

---

## Revoke Key

DELETE

```
/api-keys/{keyId}
```

---

# Dashboard Endpoint

A backend-for-frontend endpoint: shaped by what the dashboard screen needs rather than by the resources behind it, so the screen makes one request instead of four.

## Get Dashboard

GET

```
/bff/dashboard
```

```json
{
  "success": true,
  "data": {
    "stats": { "total": 12, "active": 5, "byStatus": {}, "activeBySeverity": {} },
    "activeIncidents": [],
    "services": [{ "id": "...", "name": "Payments API" }],
    "unreadNotifications": 3,
    "degraded": []
  }
}
```

`activeIncidents` holds the ten most recently updated incidents that are not resolved. If a part cannot be loaded it is `null` and named in `degraded` (`stats`, `activeIncidents`, `services` or `unreadNotifications`), and the response is still 200, so the screen shows what it has. `unreadNotifications` is the caller's own count and is never cached.

The overview is cached for 15 seconds per organization and refreshed in the background shortly before it expires. Send `X-Consistency: strong` to skip the cache.

---

# Idempotency

`POST /incidents` accepts an `Idempotency-Key` header. A client that lost the response can repeat the request with the same key and gets the first response back, with `Idempotent-Replayed: true`, instead of a second incident.

- A key is 1 to 255 characters from `A-Z a-z 0-9 . _ ~ : -`.
- Keys are scoped to the caller and the operation, so one user's key can never collide with another's.
- A response is kept for 24 hours. Only successful responses are kept; after a failure the same key can be used again.
- The same key with a different request body answers `422 IDEMPOTENCY_KEY_REUSED`.
- The same key while the first request is still running answers `409 REQUEST_IN_PROGRESS` with `Retry-After`.
- If the key store cannot be reached the request is refused with `503` rather than run without the guarantee the client asked for.
- Without the header the request simply runs.

One gap remains: the response is recorded after the work commits. If the process dies in between, the key is released after 60 seconds and a retry runs the work again.

---

# Operational Endpoints

These sit outside `/api/v1`, are meant for load balancers, orchestrators and operators, and are not part of the public API.

| Endpoint | Purpose |
|----------|---------|
| `GET /health` | Liveness: `{ "status": "healthy" }`. Checks no dependency. |
| `GET /ready` | Readiness: 200 when the instance should receive traffic, 503 when a critical dependency is down or the instance is draining. Per-probe detail is returned only with the internal token. |
| `GET /metrics` | Prometheus metrics. Needs the internal token; in production it does not exist until `INTERNAL_TOKEN` is set. |
| `GET /internal/outbox` | Where events stand: waiting, parked, oldest waiting, consumer backlog. |
| `POST /internal/outbox/{eventId}/retry` | Puts a parked event back in line. |
| `GET /internal/instances` | The live API and worker instances known to the service registry. |
| `POST /internal/jobs/{name}` | Runs a maintenance job now (202). |

The token is sent as `Authorization: Bearer <token>` or `X-Internal-Token: <token>`. Without it the `/internal` routes answer 401.

---

# Pagination

Collection endpoints return:

```json
{
  "success": true,
  "data": [],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 245,
    "pages": 13
  }
}
```

---

# Filtering

Example

```
GET /incidents?status=OPEN&severity=CRITICAL
```

---

# Sorting

Example

```
GET /incidents?sort=updatedAt&order=desc
```

---

# Searching

```
GET /incidents?q=payments
```

---

# Idempotency

Supported for:

- Incident creation
- API integrations

Header

```
Idempotency-Key: UUID
```

Repeated requests with the same key should not create duplicate incidents.

---

# Rate Limiting

Authenticated Users

```
500 requests/minute
```

API Keys

```
1000 requests/minute
```

Registration and login only

```
20 attempts/hour per IP
```

`/auth/refresh` and `/auth/me` fall under the normal user limit.

---

# Validation

Every request is validated using Zod.

Validation occurs before business logic.

---

# Authorization

Every endpoint requires:

1. Authentication
2. Organization membership
3. Permission check

Example

```
User

↓

Authenticated

↓

Organization Member

↓

Role Check

↓

Resource Ownership

↓

Business Logic
```

---

# Error Codes

Authentication

```
UNAUTHORIZED

MISSING_TOKEN

INVALID_CREDENTIALS

TOKEN_EXPIRED

INVALID_TOKEN

REFRESH_TOKEN_REVOKED

EMAIL_TAKEN
```

Validation

```
VALIDATION_ERROR
```

Incident

```
INCIDENT_NOT_FOUND

INCIDENT_ALREADY_RESOLVED
```

Service

```
SERVICE_NOT_FOUND
```

Organization

```
MEMBER_NOT_FOUND

ORGANIZATION_NOT_FOUND
```

Permissions

```
FORBIDDEN
```

---

# Future Endpoints

```
/analytics

/billing

/webhooks

/integrations

/status-pages
```

---

# OpenAPI

The complete REST API should be documented using OpenAPI 3.1.

Generated documentation should remain synchronized with implementation.

---

# Summary

The SyncBoard API provides a consistent REST interface for both the web application and external systems. Every endpoint follows predictable conventions for authentication, validation, authorization, pagination, and error handling, ensuring that the API remains stable, discoverable, and easy to extend as the platform evolves.