import { SocketEvents } from "@workspace/shared"

// The part of a Socket this module uses. A real Socket satisfies it; a test can
// pass a plain object and a fake clock.
export type ExpirableSocket = {
  readonly caller: { readonly exp: number }
  emit(event: string): unknown
  disconnect(close?: boolean): unknown
  once(event: "disconnect", listener: () => void): unknown
  use(guard: (packet: unknown, next: (error?: Error) => void) => void): unknown
}

// The handshake proves the token was valid once; this keeps the connection from
// outliving it (ADR-02). It compares exp from the verified claims against the
// clock, with no Redis or database call.
//
// Two layers: a timer closes an idle connection at exp, and a per-event guard
// covers any timer drift. In both cases the client gets auth.expired, refreshes
// through /auth/refresh and reconnects with the new cookie.
export function enforceExpiry(socket: ExpirableSocket): void {
  const expiresAt = socket.caller.exp * 1000

  const expire = (): void => {
    socket.emit(SocketEvents.AUTH_EXPIRED)
    socket.disconnect(true)
  }

  const timer = setTimeout(expire, Math.max(expiresAt - Date.now(), 0))
  socket.once("disconnect", () => clearTimeout(timer))

  // Runs for every inbound event before its handler.
  socket.use((_packet, next) => {
    if (Date.now() >= expiresAt) {
      expire()
      return
    }
    next()
  })
}
