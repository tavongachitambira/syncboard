import type { UserRole } from "@workspace/shared"

// Mirrors what the API enforces, so people aren't offered controls that would
// only be refused. The API remains the authority.
export function canRespond(role: UserRole): boolean {
  return role !== "VIEWER"
}

export function canManageServices(role: UserRole): boolean {
  return role === "OWNER" || role === "ADMIN"
}
