import type { Server } from "socket.io"

// What the bridge needs from the socket server, and nothing more. The bridge
// decides *what* should reach clients; the gateway is *how* it reaches them.
export interface RoomGateway {
  emit(room: string, event: string, message: unknown): void
  // Close every connection in the room.
  disconnect(room: string): void
}

// Adapter: presents Socket.IO (rooms, broadcast, the Redis adapter that fans out
// to the other socket servers) as the RoomGateway port.
export class SocketIoGateway implements RoomGateway {
  constructor(private readonly io: Server) {}

  emit(room: string, event: string, message: unknown): void {
    this.io.to(room).emit(event, message)
  }

  disconnect(room: string): void {
    this.io.in(room).disconnectSockets(true)
  }
}
