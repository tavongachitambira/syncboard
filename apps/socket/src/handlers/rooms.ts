import type { Socket } from "socket.io"
import {
  ErrorCode,
  Rooms,
  SocketEvents,
  incidentRoomSchema,
  type SocketAck,
} from "@workspace/shared"

// A connection can follow this many incidents at once. Rooms live in the
// server's memory, so an unbounded count would let one client use it up.
export const MAX_INCIDENT_ROOMS = 25

const failure = (code: ErrorCode, message: string): SocketAck => ({
  success: false,
  error: { code, message },
})

function replyTo(ack: unknown): (value: SocketAck) => void {
  return typeof ack === "function"
    ? (value) => {
        ack(value)
      }
    : () => undefined
}

const incidentRoomPrefix = (organizationId: string): string =>
  Rooms.incident(organizationId, "")

// Every connection is in its organization's room (new incidents, invitations)
// and in a room of its own (notifications addressed to it; evicting it when its
// owner is removed from the organization).
export async function joinBaseRooms(socket: Socket): Promise<void> {
  const { sub, organizationId } = socket.caller
  await socket.join([Rooms.organization(organizationId), Rooms.user(sub)])
}

// incident.join / incident.leave. The room name is built from the organization
// in the caller's verified token, never from the request, so the id in the
// payload can only ever select an incident room of the caller's own
// organization. (An id of another organization's incident names a room nobody
// in that organization is in, and no event is ever emitted to it.)
export function registerIncidentRoomHandlers(socket: Socket): void {
  const { organizationId } = socket.caller

  socket.on(
    SocketEvents.INCIDENT_JOIN,
    async (payload: unknown, ack?: unknown) => {
      const reply = replyTo(ack)
      const parsed = incidentRoomSchema.safeParse(payload)
      if (!parsed.success) {
        reply(failure(ErrorCode.VALIDATION_ERROR, "Validation failed."))
        return
      }

      const room = Rooms.incident(organizationId, parsed.data.incidentId)
      if (!socket.rooms.has(room)) {
        const prefix = incidentRoomPrefix(organizationId)
        const following = [...socket.rooms].filter((name) =>
          name.startsWith(prefix)
        ).length
        if (following >= MAX_INCIDENT_ROOMS) {
          reply(
            failure(
              ErrorCode.RATE_LIMITED,
              `A connection can follow at most ${MAX_INCIDENT_ROOMS} incidents.`
            )
          )
          return
        }
        await socket.join(room)
      }
      reply({ success: true })
    }
  )

  socket.on(
    SocketEvents.INCIDENT_LEAVE,
    async (payload: unknown, ack?: unknown) => {
      const reply = replyTo(ack)
      const parsed = incidentRoomSchema.safeParse(payload)
      if (!parsed.success) {
        reply(failure(ErrorCode.VALIDATION_ERROR, "Validation failed."))
        return
      }

      await socket.leave(Rooms.incident(organizationId, parsed.data.incidentId))
      reply({ success: true })
    }
  )
}
