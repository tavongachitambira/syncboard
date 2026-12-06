import { UserRole } from "@workspace/shared"
import { describe, expect, it } from "vitest"
import {
  allOf,
  anyOf,
  atLeast,
  canDeleteComment,
  canEditComment,
  enforce,
  isOwner,
  type Policy,
  type Subject,
} from "../../src/authz/policy.js"
import { thrown } from "../support/thrown.js"

const roles = [
  UserRole.VIEWER,
  UserRole.ENGINEER,
  UserRole.ADMIN,
  UserRole.OWNER,
] as const

const as = (role: UserRole, id = "me"): Subject => ({ id, role })
const always: Policy = { description: "always", allows: () => true }
const never: Policy = { description: "never", allows: () => false }

describe("authorization policies", () => {
  describe("atLeast", () => {
    it.each(
      roles.flatMap((minimum) => roles.map((role) => [minimum, role] as const))
    )("role %s is required, caller is %s", (minimum, role) => {
      expect(atLeast(minimum).allows(as(role))).toBe(
        roles.indexOf(role) >= roles.indexOf(minimum)
      )
    })

    it("hands out one shared policy per role (flyweight)", () => {
      expect(atLeast("ADMIN")).toBe(atLeast("ADMIN"))
      expect(atLeast("ADMIN")).not.toBe(atLeast("OWNER"))
    })
  })

  describe("isOwner", () => {
    it("allows only the owner of the resource", () => {
      expect(isOwner.allows(as("VIEWER", "me"), { ownerId: "me" })).toBe(true)
      expect(isOwner.allows(as("OWNER", "me"), { ownerId: "someone" })).toBe(
        false
      )
    })

    it("denies when there is no resource to own", () => {
      expect(isOwner.allows(as("OWNER", "me"))).toBe(false)
    })
  })

  describe("composition", () => {
    it("allOf needs every policy, anyOf needs one", () => {
      const subject = as("ENGINEER")

      expect(allOf(always, always).allows(subject)).toBe(true)
      expect(allOf(always, never).allows(subject)).toBe(false)
      expect(anyOf(never, always).allows(subject)).toBe(true)
      expect(anyOf(never, never).allows(subject)).toBe(false)
    })

    it("treats an empty group by its logic: all of nothing holds, any of nothing does not", () => {
      expect(allOf().allows(as("VIEWER"))).toBe(true)
      expect(anyOf().allows(as("OWNER"))).toBe(false)
    })

    it("nests, and describes itself in terms of its parts", () => {
      const policy = allOf(
        atLeast("ENGINEER"),
        anyOf(isOwner, atLeast("ADMIN"))
      )

      expect(policy.description).toBe(
        "(role ENGINEER or above) and ((owner of the resource) or (role ADMIN or above))"
      )
    })
  })

  describe("comment rules", () => {
    const mine = { ownerId: "me" }
    const theirs = { ownerId: "them" }

    it.each([
      ["VIEWER", mine, false],
      ["ENGINEER", mine, true],
      ["ENGINEER", theirs, false],
      ["ADMIN", mine, true],
      ["ADMIN", theirs, false],
      ["OWNER", theirs, false],
    ] as const)(
      "%s editing %j: %s (only your own, and never as a viewer)",
      (role, comment, expected) => {
        expect(canEditComment.allows(as(role), comment)).toBe(expected)
      }
    )

    it.each([
      ["VIEWER", mine, false],
      ["VIEWER", theirs, false],
      ["ENGINEER", mine, true],
      ["ENGINEER", theirs, false],
      ["ADMIN", theirs, true],
      ["OWNER", theirs, true],
    ] as const)(
      "%s deleting %j: %s (own, or anyone's as admin)",
      (role, comment, expected) => {
        expect(canDeleteComment.allows(as(role), comment)).toBe(expected)
      }
    )
  })

  describe("enforce", () => {
    it("does nothing when allowed", () => {
      expect(() => enforce(always, as("VIEWER"))).not.toThrow()
    })

    it("throws a 403 FORBIDDEN with the given message when denied", () => {
      expect(
        thrown(() => enforce(never, as("VIEWER"), undefined, "Not yours."))
      ).toMatchObject({
        statusCode: 403,
        code: "FORBIDDEN",
        message: "Not yours.",
      })
    })

    it("has a default message", () => {
      expect(thrown(() => enforce(never, as("VIEWER")))).toMatchObject({
        statusCode: 403,
        message: "Insufficient permissions.",
      })
    })
  })
})
