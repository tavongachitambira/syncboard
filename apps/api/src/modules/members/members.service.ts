import { randomBytes } from "node:crypto"
import type { Prisma } from "@workspace/db"
import type {
  InviteMemberInput,
  UpdateRoleInput,
  UserResponse,
} from "@workspace/shared"
import { database } from "../../lib/database.js"
import { AppError, ConflictError } from "../../lib/errors.js"
import { unitOfWork } from "../../lib/events.js"
import { isForeignKeyViolation } from "../../lib/prisma-errors.js"

// Only these columns are ever read for API responses, so password hashes never
// leave the database layer.
const memberSelect = {
  id: true,
  email: true,
  displayName: true,
  avatarUrl: true,
  role: true,
  organizationId: true,
  createdAt: true,
} satisfies Prisma.UserSelect

function toUserResponse(user: {
  id: string
  email: string
  displayName: string
  avatarUrl: string | null
  role: "OWNER" | "ADMIN" | "ENGINEER" | "VIEWER"
  organizationId: string
  createdAt: Date
}): UserResponse {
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

const memberNotFound = (): AppError =>
  new AppError("MEMBER_NOT_FOUND", "Member not found", 404)

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000

// Members of an organization. An object of async methods so a caching proxy
// can wrap it with the same type; see members.cached.ts.
export const membersService = {
  listMembers(organizationId: string): Promise<UserResponse[]> {
    return database.read(organizationId, async (client) => {
      const members = await client.user.findMany({
        where: { organizationId },
        select: memberSelect,
        orderBy: { displayName: "asc" },
      })
      return members.map(toUserResponse)
    })
  },

  inviteMember(
    organizationId: string,
    invitedById: string,
    input: InviteMemberInput
  ): Promise<{ id: string }> {
    return unitOfWork.run(async ({ tx, emit }) => {
      const invitation = await tx.invitation.create({
        data: {
          organizationId,
          email: input.email,
          role: input.role,
          invitedById,
          tokenHash: randomBytes(32).toString("hex"),
          expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
        },
        select: { id: true },
      })

      // The address is not in the event: events fan out to logs, the audit
      // trail and sockets, and an email address belongs to none of them.
      emit({
        type: "member.invited",
        organizationId,
        aggregateType: "organization",
        aggregateId: organizationId,
        actorId: invitedById,
        payload: { invitationId: invitation.id, role: input.role },
      })
      return invitation
    })
  },

  async updateMemberRole(
    organizationId: string,
    memberId: string,
    actorId: string,
    input: UpdateRoleInput
  ): Promise<UserResponse> {
    if (memberId === actorId) {
      throw new AppError(
        "INVALID_ROLE_CHANGE",
        "You cannot change your own role",
        400
      )
    }

    return unitOfWork.run(async ({ tx, emit }) => {
      const member = await tx.user.findFirst({
        where: { id: memberId, organizationId },
        select: { role: true },
      })
      if (member === null) throw memberNotFound()
      if (member.role === "OWNER") {
        throw new AppError(
          "FORBIDDEN",
          "The organization owner role cannot be changed",
          403
        )
      }

      const updated = await tx.user.update({
        where: { id: memberId },
        data: { role: input.role },
        select: memberSelect,
      })

      emit({
        type: "member.role.changed",
        organizationId,
        aggregateType: "member",
        aggregateId: memberId,
        actorId,
        payload: { memberId, from: member.role, to: updated.role },
      })
      return toUserResponse(updated)
    })
  },

  async removeMember(
    organizationId: string,
    memberId: string,
    actorId: string
  ): Promise<void> {
    if (memberId === actorId) {
      throw new AppError(
        "INVALID_MEMBER_REMOVAL",
        "You cannot remove yourself",
        400
      )
    }

    return unitOfWork.run(async ({ tx, emit }) => {
      const member = await tx.user.findFirst({
        where: { id: memberId, organizationId },
        select: { role: true },
      })
      if (member === null) throw memberNotFound()
      if (member.role === "OWNER") {
        throw new AppError(
          "FORBIDDEN",
          "The organization owner cannot be removed",
          403
        )
      }

      try {
        await tx.user.delete({ where: { id: memberId } })
      } catch (error) {
        // Services, comments, activities and operations reference their author
        // with NoAction, so a member with history on record cannot be deleted.
        if (isForeignKeyViolation(error)) {
          throw new ConflictError(
            "This member still owns services or has activity on record and cannot be removed."
          )
        }
        throw error
      }

      // Consumers choreograph from here: the session consumer revokes the
      // member's refresh tokens and the socket server drops their connections.
      emit({
        type: "member.removed",
        organizationId,
        aggregateType: "member",
        aggregateId: memberId,
        actorId,
        payload: { memberId },
      })
    })
  },
}

export type MembersService = typeof membersService
