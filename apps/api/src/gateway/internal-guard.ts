import { presentedToken as readToken, tokenMatches } from "@workspace/chassis"
import type { NextFunction, Request, RequestHandler, Response } from "express"
import { ErrorCode } from "@workspace/shared"
import { AuthenticationError, NotFoundError } from "../lib/errors.js"

export { tokenMatches }

export function presentedToken(req: Request): string | undefined {
  return readToken((name) => req.get(name))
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
