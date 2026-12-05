import type { UserRole } from "@workspace/shared"
import { AuthorizationError } from "../lib/errors.js"

// Who is asking.
export type Subject = { id: string; role: UserRole }

// What they are asking about, when the rule depends on it.
export type Resource = { ownerId: string }

// A rule that says yes or no. Rules are small and are combined into bigger ones
// instead of being re-implemented where they are needed.
export interface Policy {
  readonly description: string
  allows(subject: Subject, resource?: Resource): boolean
}

// Owner > Admin > Engineer > Viewer. The permission matrix in
// apps/docs/architecture/security-design.md is monotonic along this order.
const ROLE_RANK: Record<UserRole, number> = {
  VIEWER: 0,
  ENGINEER: 1,
  ADMIN: 2,
  OWNER: 3,
}

class RolePolicy implements Policy {
  readonly description: string

  constructor(private readonly minimum: UserRole) {
    this.description = `role ${minimum} or above`
  }

  allows(subject: Subject): boolean {
    return ROLE_RANK[subject.role] >= ROLE_RANK[this.minimum]
  }
}

// Flyweight: a role policy holds only the role it checks, and there are four
// roles, so each is built once and shared by every route and rule that uses it.
const ROLE_POLICIES: Record<UserRole, Policy> = {
  VIEWER: new RolePolicy("VIEWER"),
  ENGINEER: new RolePolicy("ENGINEER"),
  ADMIN: new RolePolicy("ADMIN"),
  OWNER: new RolePolicy("OWNER"),
}

export function atLeast(role: UserRole): Policy {
  return ROLE_POLICIES[role]
}

// The subject is the one who owns the resource (wrote the comment, say).
export const isOwner: Policy = {
  description: "owner of the resource",
  allows: (subject, resource) => resource?.ownerId === subject.id,
}

// Composite: a group of policies is itself a policy, so rules nest to any
// depth and callers treat a single rule and a combination the same way.
class AllOf implements Policy {
  readonly description: string

  constructor(private readonly policies: readonly Policy[]) {
    this.description = policies.map((p) => `(${p.description})`).join(" and ")
  }

  allows(subject: Subject, resource?: Resource): boolean {
    return this.policies.every((policy) => policy.allows(subject, resource))
  }
}

class AnyOf implements Policy {
  readonly description: string

  constructor(private readonly policies: readonly Policy[]) {
    this.description = policies.map((p) => `(${p.description})`).join(" or ")
  }

  allows(subject: Subject, resource?: Resource): boolean {
    return this.policies.some((policy) => policy.allows(subject, resource))
  }
}

export function allOf(...policies: Policy[]): Policy {
  return new AllOf(policies)
}

export function anyOf(...policies: Policy[]): Policy {
  return new AnyOf(policies)
}

// Throws the 403 the client sees when the policy says no.
export function enforce(
  policy: Policy,
  subject: Subject,
  resource?: Resource,
  message?: string
): void {
  if (!policy.allows(subject, resource)) {
    throw new AuthorizationError(message)
  }
}

// The rules that depend on who wrote a comment.
export const canEditComment: Policy = allOf(atLeast("ENGINEER"), isOwner)
export const canDeleteComment: Policy = allOf(
  atLeast("ENGINEER"),
  anyOf(isOwner, atLeast("ADMIN"))
)
