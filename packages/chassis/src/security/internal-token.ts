import { createHash, timingSafeEqual } from "node:crypto"

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest()
}

// Constant-time comparison. Both sides are hashed first so the comparison takes
// the same time whatever the lengths, and a wrong guess reveals nothing about
// how much of it was right.
export function tokenMatches(provided: unknown, expected: string): boolean {
  return (
    typeof provided === "string" &&
    timingSafeEqual(digest(provided), digest(expected))
  )
}

// The token a caller presented: `X-Internal-Token: <token>` or
// `Authorization: Bearer <token>`. `header` reads one request header by name,
// so this works for any HTTP framework.
export function presentedToken(
  header: (name: string) => string | undefined
): string | undefined {
  const direct = header("x-internal-token")
  if (direct !== undefined) return direct

  const authorization = header("authorization")
  return authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : undefined
}
