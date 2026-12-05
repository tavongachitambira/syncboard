import { createHash, timingSafeEqual } from "node:crypto"
import type { NextFunction, Request, RequestHandler, Response } from "express"
import { ErrorCode } from "@workspace/shared"
import { AuthenticationError, NotFoundError } from "../lib/errors.js"

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest()
}

export function tokenMatches(provided: unknown, expected: string): boolean {
  return (
    typeof provided === "string" &&
    timingSafeEqual(digest(provided), digest(expected))
  )
}

export function presentedToken(req: Request): string | undefined {
  const header = req.get("x-internal-token")
  if (header !== undefined) return header
  const authorization = req.get("authorization")
  return authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : undefined
}

// Least privilege for operational endpoints (/metrics, /internal/*): they
// answer only to a caller that holds INTERNAL_TOKEN. In production they do not
// exist at all until a token is configured, so a missing setting closes them
// instead of leaving them open. Outside production a missing token leaves them
// open for local development.
export function internalGuard(options: {
  token: string | undefined
  production: boolean
}): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (options.token === undefined) {
      if (options.production) throw new NotFoundError("Route")
      next()
      return
    }
    if (!tokenMatches(presentedToken(req), options.token)) {
      throw new AuthenticationError(
        "Invalid internal token.",
        ErrorCode.INVALID_TOKEN
      )
    }
    next()
  }
}
