import { ErrorCode } from "@workspace/shared"

// Error classes from apps/docs/engineering/error-handling.md.
// Everything thrown to the client extends AppError.

export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number,
    public readonly details?: Record<string, string>
  ) {
    super(message)
    this.name = this.constructor.name
    Error.captureStackTrace(this, this.constructor)
  }
}

export class ValidationError extends AppError {
  constructor(details: Record<string, string>) {
    super(ErrorCode.VALIDATION_ERROR, "Validation failed.", 400, details)
  }
}

// 401 variants (MISSING_TOKEN, TOKEN_EXPIRED, ...) share one class; the code
// tells the client what to do next.
export class AuthenticationError extends AppError {
  constructor(
    message = "Authentication required.",
    code: ErrorCode = ErrorCode.UNAUTHORIZED
  ) {
    super(code, message, 401)
  }
}

export class AuthorizationError extends AppError {
  constructor(message = "Insufficient permissions.") {
    super(ErrorCode.FORBIDDEN, message, 403)
  }
}

export class NotFoundError extends AppError {
  constructor(resource: string) {
    super(
      `${resource.toUpperCase()}_NOT_FOUND`,
      `${resource} does not exist.`,
      404
    )
  }
}

// 422: the request is well formed but breaks a domain rule, e.g. modifying an
// incident that is already resolved.
export class BusinessError extends AppError {
  constructor(code: ErrorCode, message: string) {
    super(code, message, 422)
  }
}

export class ConflictError extends AppError {
  constructor(message: string, code: ErrorCode = ErrorCode.CONFLICT) {
    super(code, message, 409)
  }
}

// 422: an Idempotency-Key was sent again with a different request.
export class IdempotencyKeyReusedError extends AppError {
  constructor() {
    super(
      ErrorCode.IDEMPOTENCY_KEY_REUSED,
      "This Idempotency-Key was already used with a different request.",
      422
    )
  }
}

// 409: the request that holds this Idempotency-Key has not finished yet.
export class RequestInProgressError extends AppError {
  constructor(public readonly retryAfterSeconds = 1) {
    super(
      ErrorCode.REQUEST_IN_PROGRESS,
      "A request with this Idempotency-Key is still being processed.",
      409
    )
  }
}

export class RateLimitError extends AppError {
  constructor(public readonly retryAfterSeconds?: number) {
    super(
      ErrorCode.RATE_LIMITED,
      "Too many requests. Please try again later.",
      429
    )
  }
}

// 503: the server is shedding load or a dependency is down. The client should
// retry after the delay in the Retry-After header.
export class ServiceUnavailableError extends AppError {
  constructor(
    message = "The service is temporarily unavailable. Please try again shortly.",
    public readonly retryAfterSeconds = 1
  ) {
    super(ErrorCode.SERVICE_UNAVAILABLE, message, 503)
  }
}

// How long the client should wait before retrying, for the errors that say.
export function retryAfterOf(error: AppError): number | undefined {
  return "retryAfterSeconds" in error &&
    typeof error.retryAfterSeconds === "number"
    ? error.retryAfterSeconds
    : undefined
}
