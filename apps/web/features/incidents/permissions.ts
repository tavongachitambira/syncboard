import type { CommentResponse, UserRole } from "@workspace/shared"

// Mirrors what the API enforces, so people aren't offered controls that would
// only be refused. The API remains the authority.
export function canRespond(role: UserRole): boolean {
  return role !== "VIEWER"
}

export function canManageServices(role: UserRole): boolean {
  return role === "OWNER" || role === "ADMIN"
}

type Person = { id: string; role: UserRole }

// Only its author can reword a comment.
export function canEditComment(
  person: Person,
  comment: CommentResponse
): boolean {
  return canRespond(person.role) && comment.author.id === person.id
}

// Admins and owners can also remove anyone's.
export function canDeleteComment(
  person: Person,
  comment: CommentResponse
): boolean {
  return (
    canEditComment(person, comment) ||
    person.role === "OWNER" ||
    person.role === "ADMIN"
  )
}
