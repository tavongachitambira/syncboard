// Machine-readable error codes. Mirrors the table in
// apps/docs/engineering/error-handling.md.

export const ErrorCode = {
  VALIDATION_ERROR: "VALIDATION_ERROR",
  UNAUTHORIZED: "UNAUTHORIZED",
  MISSING_TOKEN: "MISSING_TOKEN",
  INVALID_CREDENTIALS: "INVALID_CREDENTIALS",
  TOKEN_EXPIRED: "TOKEN_EXPIRED",
  INVALID_TOKEN: "INVALID_TOKEN",
  REFRESH_TOKEN_REVOKED: "REFRESH_TOKEN_REVOKED",
  EMAIL_TAKEN: "EMAIL_TAKEN",
  FORBIDDEN: "FORBIDDEN",
  INCIDENT_NOT_FOUND: "INCIDENT_NOT_FOUND",
  INCIDENT_ALREADY_RESOLVED: "INCIDENT_ALREADY_RESOLVED",
  SERVICE_NOT_FOUND: "SERVICE_NOT_FOUND",
  MEMBER_NOT_FOUND: "MEMBER_NOT_FOUND",
  ORGANIZATION_NOT_FOUND: "ORGANIZATION_NOT_FOUND",
  CONFLICT: "CONFLICT",
  // An Idempotency-Key was sent again with a different request body.
  IDEMPOTENCY_KEY_REUSED: "IDEMPOTENCY_KEY_REUSED",
  // The request behind this Idempotency-Key is still being processed.
  REQUEST_IN_PROGRESS: "REQUEST_IN_PROGRESS",
  RATE_LIMITED: "RATE_LIMITED",
  // The server is shedding load or a dependency is down; retry after the
  // Retry-After header.
  SERVICE_UNAVAILABLE: "SERVICE_UNAVAILABLE",
  INTERNAL_ERROR: "INTERNAL_ERROR",
} as const
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode]
