import type {
  CommentResponse,
  CreateCommentInput,
  UpdateCommentInput,
} from "@workspace/shared"
import {
  canDeleteComment,
  canEditComment,
  enforce,
  type Subject,
} from "../../authz/policy.js"
import { database } from "../../lib/database.js"
import { AppError } from "../../lib/errors.js"
import { unitOfWork } from "../../lib/events.js"
import { prisma } from "../../lib/prisma.js"

// Only what a comment shows of its author: never the rest of the user row.
const commentInclude = {
  author: { select: { id: true, displayName: true, avatarUrl: true } },
} as const

function toCommentResponse(c: {
  id: string
  incidentId: string
  content: string
  createdAt: Date
  author: { id: string; displayName: string; avatarUrl: string | null }
}): CommentResponse {
  return {
    id: c.id,
    incidentId: c.incidentId,
    author: {
      id: c.author.id,
      displayName: c.author.displayName,
      avatarUrl: c.author.avatarUrl,
    },
    content: c.content,
    createdAt: c.createdAt.toISOString(),
  }
}

const incidentNotFound = (): AppError =>
  new AppError("INCIDENT_NOT_FOUND", "Incident not found", 404)

const commentNotFound = (): AppError =>
  new AppError("COMMENT_NOT_FOUND", "Comment not found", 404)

export function listComments(
  organizationId: string,
  incidentId: string
): Promise<CommentResponse[]> {
  return database.read(organizationId, async (client) => {
    // Verify the incident belongs to this organization.
    const incident = await client.incident.findFirst({
      where: { id: incidentId, organizationId },
      select: { id: true },
    })
    if (incident === null) throw incidentNotFound()

    const comments = await client.comment.findMany({
      where: { incidentId },
      include: commentInclude,
      orderBy: { createdAt: "asc" },
    })
    return comments.map(toCommentResponse)
  })
}

export async function createComment(
  organizationId: string,
  incidentId: string,
  authorId: string,
  input: CreateCommentInput
): Promise<CommentResponse> {
  const incident = await prisma.incident.findFirst({
    where: { id: incidentId, organizationId },
    select: { id: true },
  })
  if (incident === null) throw incidentNotFound()

  return unitOfWork.run(async ({ tx, emit, recordActivity }) => {
    const row = await tx.comment.create({
      data: { incidentId, authorId, content: input.content },
      include: commentInclude,
    })
    await recordActivity({
      organizationId,
      incidentId,
      actorId: authorId,
      type: "COMMENT_ADDED",
      payload: { commentId: row.id },
    })

    const comment = toCommentResponse(row)
    emit({
      type: "incident.comment.created",
      organizationId,
      aggregateType: "incident",
      aggregateId: incidentId,
      actorId: authorId,
      payload: { comment },
    })
    return comment
  })
}

export function updateComment(
  organizationId: string,
  incidentId: string,
  commentId: string,
  actor: Subject,
  input: UpdateCommentInput
): Promise<CommentResponse> {
  return unitOfWork.run(async ({ tx, emit }) => {
    const existing = await tx.comment.findFirst({
      where: { id: commentId, incidentId, incident: { organizationId } },
      select: { authorId: true },
    })
    if (existing === null) throw commentNotFound()

    enforce(
      canEditComment,
      actor,
      { ownerId: existing.authorId },
      "You can only edit your own comments"
    )

    const row = await tx.comment.update({
      where: { id: commentId },
      data: { content: input.content },
      include: commentInclude,
    })

    const comment = toCommentResponse(row)
    emit({
      type: "incident.comment.updated",
      organizationId,
      aggregateType: "incident",
      aggregateId: incidentId,
      actorId: actor.id,
      payload: { comment },
    })
    return comment
  })
}

export function deleteComment(
  organizationId: string,
  incidentId: string,
  commentId: string,
  actor: Subject
): Promise<void> {
  return unitOfWork.run(async ({ tx, emit }) => {
    const existing = await tx.comment.findFirst({
      where: { id: commentId, incidentId, incident: { organizationId } },
      select: { authorId: true },
    })
    if (existing === null) throw commentNotFound()

    enforce(
      canDeleteComment,
      actor,
      { ownerId: existing.authorId },
      "You can only delete your own comments"
    )

    // deleteMany, not delete: a concurrent delete leaves nothing to remove and
    // is reported as not found instead of failing the transaction.
    const { count } = await tx.comment.deleteMany({
      where: { id: commentId, incidentId },
    })
    if (count === 0) throw commentNotFound()

    emit({
      type: "incident.comment.deleted",
      organizationId,
      aggregateType: "incident",
      aggregateId: incidentId,
      actorId: actor.id,
      payload: { incidentId, commentId },
    })
  })
}
