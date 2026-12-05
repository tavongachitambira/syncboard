import type { Organization, User } from "@workspace/db"
import type { OrganizationResponse, UserResponse } from "@workspace/shared"
import { refreshTokens } from "../../lib/redis.js"
import {
  hashToken,
  issueTokenPair,
  verifyAccessToken,
} from "../../lib/tokens.js"

export type AuthSession = {
  user: UserResponse
  organization: OrganizationResponse
  accessToken: string
  refreshToken: string
}

export function toUserResponse(user: User): UserResponse {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    role: user.role,
    organizationId: user.organizationId,
    createdAt: user.createdAt.toISOString(),
  }
}

export function toOrganizationResponse(
  organization: Organization
): OrganizationResponse {
  return {
    id: organization.id,
    name: organization.name,
    slug: organization.slug,
    createdAt: organization.createdAt.toISOString(),
  }
}

// Issues a token pair and registers the refresh token. The jti of the access
// token is the registry key, so refresh and logout can find the entry again.
export async function startSession(
  user: User,
  organization: Organization
): Promise<AuthSession> {
  const { accessToken, refreshToken } = await issueTokenPair({
    userId: user.id,
    organizationId: user.organizationId,
    role: user.role,
  })

  const { jti } = await verifyAccessToken(accessToken)
  await refreshTokens.set(user.id, jti, hashToken(refreshToken))

  return {
    user: toUserResponse(user),
    organization: toOrganizationResponse(organization),
    accessToken,
    refreshToken,
  }
}
