import { z } from "zod"
import type { ErrorCode } from "../constants/errors.ts"

// Payload of incident.join and incident.leave.
export const incidentRoomSchema = z.object({ incidentId: z.uuid() })
export type IncidentRoomInput = z.infer<typeof incidentRoomSchema>

// What the server answers to a client event that asked for an acknowledgement.
export type SocketAck = { ok: true } | { ok: false; code: ErrorCode }
