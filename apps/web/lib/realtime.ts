import { io } from "socket.io-client"
import {
  SocketEvents,
  type SocketAck,
  type SocketMessage,
} from "@workspace/shared"
import { refreshSession } from "@/lib/api"

// Behind the reverse proxy the socket server shares the API's origin. In
// development it is a separate server on :4001, same site as the web app, so
// cookies flow. NEXT_PUBLIC_SOCKET_URL overrides both.
function defaultSocketUrl(apiUrl: string | undefined): string {
  if (!apiUrl) return "http://localhost:4001"
  if (apiUrl.startsWith("/")) return "/"
  const { hostname, origin } = new URL(apiUrl)
  const local = hostname === "localhost" || hostname === "127.0.0.1"
  return local ? `http://${hostname}:4001` : origin
}

const SOCKET_URL =
  process.env.NEXT_PUBLIC_SOCKET_URL ??
  defaultSocketUrl(process.env.NEXT_PUBLIC_API_URL)

export type LiveState = "syncing" | "live" | "reconnecting" | "offline"

// Waits before asking again after the server closed or refused the connection.
const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 15_000, 30_000]
// After this many failures in a row it is no longer just "reconnecting".
const OFFLINE_AFTER = 3
const JOIN_TIMEOUT_MS = 5_000
// One change arrives as several events; they are collected into one.
const SETTLE_MS = 200

// The events that mean an incident on screen is out of date.
const INCIDENT_CHANGES = [
  SocketEvents.INCIDENT_UPDATED,
  SocketEvents.INCIDENT_STATUS_CHANGED,
  SocketEvents.INCIDENT_SEVERITY_CHANGED,
  SocketEvents.INCIDENT_RESOLVED,
  SocketEvents.INCIDENT_ASSIGNMENT_CREATED,
  SocketEvents.INCIDENT_ASSIGNMENT_REMOVED,
  SocketEvents.INCIDENT_ACTIVITY_CREATED,
  SocketEvents.INCIDENT_COMMENT_CREATED,
  SocketEvents.INCIDENT_COMMENT_UPDATED,
  SocketEvents.INCIDENT_COMMENT_DELETED,
]

/**
 * Follows one incident on the socket server, through dropped networks, server
 * restarts and expired tokens.
 *
 * `onChange` means what is on screen may be out of date: something happened, or
 * may have while nobody was listening. Missed events are never replayed, so the
 * caller reads the current state from the API.
 *
 * Returns the function that stops following.
 */
export function followIncident(
  incidentId: string,
  {
    onChange,
    onState,
  }: { onChange: () => void; onState: (state: LiveState) => void }
): () => void {
  // The access-token cookie is what authenticates the connection.
  const socket = io(SOCKET_URL, { path: "/socket", withCredentials: true })
  // Failures in a row, of any kind: decides what the reader is told.
  let failures = 0
  // Reconnects started here since it last worked: decides how long to wait.
  // Network failures are left out, as socket.io paces those itself.
  let retries = 0
  let retry: number | undefined
  let settle: number | undefined
  let stopped = false

  function changed() {
    settle ??= window.setTimeout(() => {
      settle = undefined
      onChange()
    }, SETTLE_MS)
  }

  function lost() {
    if (stopped) return
    onState(failures < OFFLINE_AFTER ? "reconnecting" : "offline")
    // socket.io retries a dropped network by itself (`active`). It does not
    // when the server closed or refused the connection, as happens when the
    // token expires or the server restarts.
    if (socket.active || retry !== undefined) return
    const step = Math.min(retries, RETRY_DELAYS_MS.length - 1)
    retries += 1
    retry = window.setTimeout(async () => {
      // Usually it is the token, so renew that first.
      await refreshSession()
      retry = undefined
      if (!stopped) socket.connect()
    }, RETRY_DELAYS_MS[step])
  }

  socket.on("connect", () => {
    socket
      .timeout(JOIN_TIMEOUT_MS)
      .emit(
        SocketEvents.INCIDENT_JOIN,
        { incidentId },
        (timedOut: Error | null, ack?: SocketAck) => {
          // A dropped connection also fails a waiting join. `lost` has that
          // case, and disconnecting here would end socket.io's own retrying.
          if (stopped || !socket.connected) return
          if (timedOut || !ack) {
            failures += 1
            socket.disconnect()
            return
          }
          // A refusal won't change by asking again.
          if (!ack.success) return onState("offline")
          failures = 0
          retries = 0
          onState("live")
          // Whatever happened before joining was never sent here.
          changed()
        }
      )
  })
  socket.on("disconnect", lost)
  socket.on("connect_error", () => {
    failures += 1
    lost()
  })
  for (const event of INCIDENT_CHANGES) {
    socket.on(event, (message: SocketMessage) => {
      if (message.resourceId === incidentId) changed()
    })
  }

  return () => {
    stopped = true
    window.clearTimeout(retry)
    window.clearTimeout(settle)
    socket.disconnect()
  }
}
