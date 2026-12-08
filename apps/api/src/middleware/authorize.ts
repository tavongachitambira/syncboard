import type { NextFunction, Request, RequestHandler, Response } from "express"
import type { UserRole } from "@workspace/shared"
import { anyOf, atLeast, enforce, type Policy } from "../authz/policy.js"
import { AuthenticationError } from "../lib/errors.js"

// Runs a policy that depends only on who is asking. Rules about a particular
// resource (is this your comment?) are checked where the resource is loaded,
// with enforce().
export function requirePolicy(policy: Policy): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (req.caller === undefined) throw new AuthenticationError()

    enforce(policy, { id: req.caller.sub, role: req.caller.role })
    next()
  }
}

// Allows callers whose role ranks at or above any of the given roles.
// Must run after authenticate.
//
//   router.patch("/:id", authorize("ENGINEER"), handler)
export function authorize(...roles: UserRole[]): RequestHandler {
  return requirePolicy(anyOf(...roles.map(atLeast)))
}
