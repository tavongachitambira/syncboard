import { afterAll } from "vitest"
import { io, type Socket } from "socket.io-client"
import { ACCESS_TOKEN_COOKIE, SocketEvents } from "@workspace/shared"
import { z } from "zod"
import { requireStack, type Member } from "./world.js"

// What the socket server wraps every pushed event in.
export const envelopeShape = z.object({
  eventId: z.string(),
  timestamp: z.string(),
  organizationId: z.string(),
  resourceId: z.string(),
  data: z.unknown(),
})
export type Envelope = z.infer<typeof envelopeShape>

const open: RealtimeClient[] = []

afterAll(() => {
  for (const client of open.splice(0)) client.close()
})

// A browser tab, as far as the server can tell: it connects with the session's
// access token cookie and then listens.
export class RealtimeClient {
  readonly received: { event: string; data: unknown }[] = []

  private constructor(
    readonly socket: Socket,
    readonly member: Member
  ) {
    socket.onAny((event: string, data: unknown) => {
      this.received.push({ event, data })
    })
  }

  static async connect(member: Member): Promise<RealtimeClient> {
    const token = member.client.cookie(ACCESS_TOKEN_COOKIE)
    if (token === undefined) throw new Error("The member is not signed in")
    const socket = io(requireStack().socketUrl, {
      path: "/socket",
      transports: ["websocket"],
      extraHeaders: { cookie: `${ACCESS_TOKEN_COOKIE}=${token}` },
      forceNew: true,
      reconnection: false,
    })
    const client = new RealtimeClient(socket, member)
    open.push(client)
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve)
      socket.once("connect_error", reject)
    })
    return client
  }

  // Tries to connect without a session and returns what the server said.
  static refused(cookie?: string): Promise<string> {
    const socket = io(requireStack().socketUrl, {
      path: "/socket",
      transports: ["websocket"],
      extraHeaders: cookie === undefined ? {} : { cookie },
      forceNew: true,
      reconnection: false,
    })
    return new Promise((resolve, reject) => {
      socket.once("connect", () => {
        socket.close()
        reject(new Error("Connected; expected the server to refuse"))
      })
      socket.once("connect_error", (error) => {
        socket.close()
        resolve(error.message)
      })
    })
  }

  named(event: string): Envelope[] {
    return this.received
      .filter((entry) => entry.event === event)
      .map((entry) => envelopeShape.parse(entry.data))
  }

  // Starts following an incident: its updates, comments and assignments.
  async follow(incidentId: string): Promise<unknown> {
    return this.socket
      .timeout(3_000)
      .emitWithAck(SocketEvents.INCIDENT_JOIN, { incidentId })
  }

  async waitFor(
    predicate: () => boolean,
    what: string,
    timeoutMs = 5_000
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (!predicate()) {
      if (Date.now() > deadline)
        throw new Error(`Timed out waiting for ${what}`)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  // Resolves with why the connection ended; "io server disconnect" is the
  // server closing it.
  disconnected(timeoutMs = 5_000): Promise<string> {
    return new Promise((resolve, reject) => {
      if (this.socket.disconnected) {
        resolve("already disconnected")
        return
      }
      const timer = setTimeout(
        () => reject(new Error("Timed out waiting for the disconnect")),
        timeoutMs
      )
      this.socket.once("disconnect", (reason) => {
        clearTimeout(timer)
        resolve(reason)
      })
    })
  }

  close(): void {
    this.socket.close()
  }
}
