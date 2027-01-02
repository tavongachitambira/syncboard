import { io, type Socket } from "socket.io-client"
import {
  SocketEvents,
  type IncidentSnapshot,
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
// A list hears about every incident, so it is read again less eagerly.
const LIST_SETTLE_MS = 1_000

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

// What came of asking to be sent something, after connecting.
type Answer = "subscribed" | "no-answer" | "refused"

/**
 * One connection to the socket server, kept up through dropped networks, server
 * restarts and expired tokens. `subscribe` runs after every connect; once it
 * answers "subscribed", events will arrive and `onSubscribed` is called.
 */
function keepConnected({
  subscribe,
  onSubscribed,
  onState = () => {},
}: {
  subscribe: (socket: Socket, answer: (result: Answer) => void) => void
  onSubscribed: () => void
  onState?: (state: LiveState) => void
}): { socket: Socket; close: () => void } {
  // The access-token cookie is what authenticates the connection.
  const socket = io(SOCKET_URL, { path: "/socket", withCredentials: true })
  // Failures in a row, of any kind: decides what the reader is told.
  let failures = 0
  // Reconnects started here since it last worked: decides how long to wait.
  // Network failures are left out, as socket.io paces those itself.
  let retries = 0
  let retry: number | undefined
  let stopped = false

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
    subscribe(socket, (result) => {
      // A dropped connection also fails a waiting request. `lost` has that
      // case, and disconnecting here would end socket.io's own retrying.
      if (stopped || !socket.connected) return
      if (result === "no-answer") {
        failures += 1
        socket.disconnect()
        return
      }
      // A refusal won't change by asking again.
      if (result === "refused") return onState("offline")
      failures = 0
      retries = 0
      onState("live")
      onSubscribed()
    })
  })
  socket.on("disconnect", lost)
  socket.on("connect_error", () => {
    failures += 1
    lost()
  })

  return {
    socket,
    close() {
      stopped = true
      window.clearTimeout(retry)
      socket.disconnect()
    },
  }
}

// Turns a burst of calls into one, shortly after the first.
function settled(
  run: () => void,
  wait = SETTLE_MS
): { call: () => void; cancel: () => void } {
  let timer: number | undefined
  return {
    call() {
      timer ??= window.setTimeout(() => {
        timer = undefined
        run()
      }, wait)
    },
    cancel() {
      window.clearTimeout(timer)
    },
  }
}

/**
 * Follows one incident.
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
  const changed = settled(onChange)
  const connection = keepConnected({
    subscribe(socket, answer) {
      socket
        .timeout(JOIN_TIMEOUT_MS)
        .emit(
          SocketEvents.INCIDENT_JOIN,
          { incidentId },
          (timedOut: Error | null, ack?: SocketAck) => {
            if (timedOut || !ack) return answer("no-answer")
            answer(ack.success ? "subscribed" : "refused")
          }
        )
    },
    // Whatever happened before joining was never sent here.
    onSubscribed: changed.call,
    onState,
  })
  for (const event of INCIDENT_CHANGES) {
    connection.socket.on(event, (message: SocketMessage) => {
      if (message.resourceId === incidentId) changed.call()
    })
  }

  return () => {
    changed.cancel()
    connection.close()
  }
}

export type OrganizationNews = {
  // Incidents declared since the last report.
  declared: readonly IncidentSnapshot[]
  // An incident was edited or resolved, or its assignees changed.
  changed: boolean
  // The connection was down for a while: anything may have happened.
  reconnected: boolean
}

/**
 * Follows what the organization's room announces about incidents: new ones, and
 * that existing ones have changed.
 *
 * `onChange` is also called after every connect, with nothing to tell, as
 * missed events are never replayed. A burst of news makes one call, and a
 * hidden tab gets it when it is next shown.
 *
 * Returns the function that stops following.
 */
export function followOrganization(
  onChange: (news: OrganizationNews) => void,
  onState?: (state: LiveState) => void
): () => void {
  // By id, so an event delivered twice counts once.
  const declared = new Map<string, IncidentSnapshot>()
  let changed = false
  let connectedBefore = false
  let reconnected = false
  // Something has happened that has not been reported yet.
  let due = false

  function flush() {
    if (!due || document.visibilityState === "hidden") return
    due = false
    const news = { declared: [...declared.values()], changed, reconnected }
    declared.clear()
    changed = false
    reconnected = false
    onChange(news)
  }
  const report = settled(flush, LIST_SETTLE_MS)
  function note() {
    due = true
    report.call()
  }

  const connection = keepConnected({
    // The server puts every connection in its organization's room by itself.
    subscribe: (_socket, answer) => answer("subscribed"),
    onSubscribed() {
      reconnected ||= connectedBefore
      connectedBefore = true
      note()
    },
    onState,
  })
  connection.socket.on(
    SocketEvents.INCIDENT_CREATED,
    (message: SocketMessage) => {
      const incident = message.data as IncidentSnapshot
      declared.set(incident.id, incident)
      note()
    }
  )
  connection.socket.on(SocketEvents.INCIDENT_CHANGED, () => {
    changed = true
    note()
  })
  document.addEventListener("visibilitychange", flush)

  return () => {
    document.removeEventListener("visibilitychange", flush)
    report.cancel()
    connection.close()
  }
}
