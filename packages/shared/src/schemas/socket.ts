import { z } from "zod"
import type { ErrorCode } from "../constants/errors.ts"

// Payload of incident.join and incident.leave.
export const incidentRoomSchema = z.object({ incidentId: z.uuid() })
export type IncidentRoomInput = z.infer<typeof incidentRoomSchema>

// What the server answers to a client event that asked for an acknowledgement.
// The failure carries the same code and message as a REST error body (see
// engineering/error-handling.md, "WebSocket Errors").
export type SocketAck =
  | { success: true }
  | { success: false; error: { code: ErrorCode; message: string } }
