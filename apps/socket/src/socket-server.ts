import { createServer, type Server as HttpServer } from "node:http"
import type { RequestListener } from "node:http"
import type { MetricsSink } from "@workspace/chassis"
import type { Logger } from "pino"
import { Server, type ServerOptions } from "socket.io"
import {
  joinBaseRooms,
  registerIncidentRoomHandlers,
} from "./handlers/rooms.js"
import { createAuthenticator } from "./middleware/authenticate.js"
import { enforceExpiry } from "./middleware/enforce-expiry.js"
import { createOriginCheck } from "./middleware/origin-check.js"

export type SocketServerOptions = {
  // Origin of the web app: CORS and the handshake Origin check.
  webUrl: string
  // PEM public key that verifies access tokens.
  publicKey: string
  // Answers everything outside the /socket path.
  httpHandler: RequestListener
  logger: Logger
  metrics: MetricsSink
  // Optional Socket.IO settings; tests pass an in-memory adapter by default.
  adapter?: ServerOptions["adapter"]
}

// Builds the HTTP server and the Socket.IO server on it. Does not listen and
// does not read the environment, so a test can run the real thing on a port of
// its own.
export function createSocketServer(options: SocketServerOptions): {
  httpServer: HttpServer
  io: Server
} {
  const { logger, metrics } = options
  const httpServer = createServer(options.httpHandler)

  const io = new Server(httpServer, {
    path: "/socket",
    allowRequest: createOriginCheck(options.webUrl),
    cors: { origin: options.webUrl, credentials: true },
    ...(options.adapter !== undefined && { adapter: options.adapter }),
  })

  // Rejects the handshake before any event handler can run.
  io.use(createAuthenticator(options.publicKey))

  io.on("connection", (socket) => {
    const { sub: userId, organizationId } = socket.caller

    enforceExpiry(socket)
    registerIncidentRoomHandlers(socket)
    // Joined before the connection is announced, so an event published right
    // after the client sees "connect" is not missed.
    void joinBaseRooms(socket).then(() => {
      metrics.count("socket_connections_total")
      metrics.gauge("socket_connections_active", io.engine.clientsCount)
      logger.info({ userId, organizationId }, "socket connected")
    })

    socket.on("disconnect", (reason) => {
      metrics.count("socket_disconnects_total", { reason })
      metrics.gauge("socket_connections_active", io.engine.clientsCount)
      logger.info({ userId, reason }, "socket disconnected")
    })
  })

  return { httpServer, io }
}
