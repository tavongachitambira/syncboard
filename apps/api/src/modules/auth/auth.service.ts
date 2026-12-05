import {
  ErrorCode,
  type JwtPayload,
  type LoginInput,
  type RegisterInput,
} from "@workspace/shared"
import { AuthenticationError } from "../../lib/errors.js"
import { unitOfWork } from "../../lib/events.js"
import { getDummyHash, verifyPassword } from "../../lib/password.js"
import { prisma } from "../../lib/prisma.js"
import { refreshTokens } from "../../lib/redis.js"
import { hashToken, hashesMatch, verifyAccessToken } from "../../lib/tokens.js"
import { registerOrganization } from "./register-organization.js"
import {
  startSession,
  toOrganizationResponse,
  toUserResponse,
  type AuthSession,
} from "./session.js"

export type { AuthSession } from "./session.js"

export function register(input: RegisterInput): Promise<AuthSession> {
  return registerOrganization(input)
}

export async function login(input: LoginInput): Promise<AuthSession> {
  const user = await prisma.user.findUnique({
    where: { email: input.email },
    include: { organization: true },
  })

  // Always run bcrypt so response time does not reveal whether the email exists.
  const passwordValid = await verifyPassword(
    input.password,
    user?.passwordHash ?? (await getDummyHash())
  )

  if (user === null || !passwordValid) {
    throw new AuthenticationError(
      "Invalid email or password.",
      ErrorCode.INVALID_CREDENTIALS
    )
  }

  const session = await startSession(user, user.organization)

  // Recorded for the audit trail: who signed in, when, under which request.
  await unitOfWork.run(({ emit }) => {
    emit({
      type: "auth.login.succeeded",
      organizationId: user.organizationId,
      aggregateType: "member",
      aggregateId: user.id,
      actorId: user.id,
      payload: { userId: user.id },
    })
    return Promise.resolve()
  })
  return session
}

// Rotates the refresh token. The access token may be expired but must carry a
// valid signature: its sub and jti locate the registry entry.
export async function refresh(
  rawRefreshToken: string,
  rawAccessToken: string
): Promise<AuthSession> {
  let claims
  try {
    claims = await verifyAccessToken(rawAccessToken, { allowExpired: true })
  } catch {
    throw new AuthenticationError(
      "Invalid access token.",
      ErrorCode.INVALID_TOKEN
    )
  }

  const storedHash = await refreshTokens.consume(claims.sub, claims.jti)

  // Missing means the token was already used or revoked; a mismatch means a
  // forged or stale cookie. Either way, treat it as compromise.
  if (
    storedHash === null ||
    !hashesMatch(storedHash, hashToken(rawRefreshToken))
  ) {
    await refreshTokens.deleteAll(claims.sub)
    throw new AuthenticationError(
      "Refresh token is no longer valid.",
      ErrorCode.REFRESH_TOKEN_REVOKED
    )
  }

  // Role and organization are re-read so changes apply from the next refresh.
  const user = await prisma.user.findUnique({
    where: { id: claims.sub },
    include: { organization: true },
  })
  if (user === null) throw new AuthenticationError()

  return startSession(user, user.organization)
}

export async function logout(
  rawAccessToken: string | undefined
): Promise<void> {
  if (rawAccessToken === undefined) return

  let claims: JwtPayload
  try {
    claims = await verifyAccessToken(rawAccessToken, { allowExpired: true })
  } catch {
    // An unreadable token has no registry entry to revoke.
    return
  }

  await refreshTokens.delete(claims.sub, claims.jti)
  await unitOfWork.run(({ emit }) => {
    emit({
      type: "auth.logout",
      organizationId: claims.organizationId,
      aggregateType: "member",
      aggregateId: claims.sub,
      actorId: claims.sub,
      payload: { userId: claims.sub },
    })
    return Promise.resolve()
  })
}

export async function getMe(
  userId: string
): Promise<Pick<AuthSession, "user" | "organization">> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { organization: true },
  })
  if (user === null) throw new AuthenticationError()

  return {
    user: toUserResponse(user),
    organization: toOrganizationResponse(user.organization),
  }
}
