import { exportSPKI, generateKeyPair, SignJWT } from "jose"
import { uuid } from "@workspace/shared/testing"

export type TestKeys = { privateKey: CryptoKey; publicPem: string }

export async function createKeys(): Promise<TestKeys> {
  const { publicKey, privateKey } = await generateKeyPair("RS256", {
    extractable: true,
  })
  return { privateKey, publicPem: await exportSPKI(publicKey) }
}

export type TestUser = {
  sub: string
  organizationId: string
  role: "OWNER" | "ADMIN" | "ENGINEER" | "VIEWER"
}

export function user(overrides: Partial<TestUser> = {}): TestUser {
  return {
    sub: uuid(),
    organizationId: uuid(),
    role: "ENGINEER",
    ...overrides,
  }
}

// Claims of an access token the way the API issues them.
export function claimsOf(who: TestUser): Record<string, unknown> {
  return { organizationId: who.organizationId, role: who.role }
}

// An access token signed with `keys`: RS256, subject and jti set, valid for
// `expiresInSeconds` (negative = already expired). `claims` replaces the
// organization and role claims, so a test can leave one out.
export async function signToken(
  keys: TestKeys,
  who: TestUser,
  expiresInSeconds = 900,
  claims: Record<string, unknown> = claimsOf(who)
): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "v1" })
    .setSubject(who.sub)
    .setJti(uuid())
    .setIssuedAt(Math.min(now, now + expiresInSeconds - 1))
    .setExpirationTime(now + expiresInSeconds)
    .sign(keys.privateKey)
}

// A token that claims to be HS256, signed with a secret: what an attacker
// forging a token against a server that trusts the header's algorithm sends.
export async function signWithSecret(
  who: TestUser,
  secret: string
): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT(claimsOf(who))
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(who.sub)
    .setJti(uuid())
    .setIssuedAt(now)
    .setExpirationTime(now + 900)
    .sign(new TextEncoder().encode(secret))
}
