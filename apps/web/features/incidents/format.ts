import { ErrorCode } from "@workspace/shared"
import { ApiError } from "@/lib/api"

export function formatAgo(iso: string, now: number): string {
  const seconds = Math.round((now - Date.parse(iso)) / 1000)
  if (seconds < 45) return "just now"
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" })
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  })
}

// What went wrong, in words a person can act on.
export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    return error.code === ErrorCode.FORBIDDEN
      ? "You don't have permission to do that."
      : error.message
  }
  // fetch itself failed: no connection, or the API is down.
  return "We couldn't reach the server. Check your connection and try again."
}
