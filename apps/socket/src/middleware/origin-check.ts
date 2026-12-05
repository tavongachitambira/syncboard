import type { IncomingMessage } from "node:http"

// CORS does not apply to WebSocket handshakes, so the origin is checked here.
// Browsers always send Origin; requests without one cannot be cross-site
// browser requests.
export function createOriginCheck(
  webUrl: string
): (
  req: IncomingMessage,
  callback: (error: string | null | undefined, success: boolean) => void
) => void {
  const allowedOrigin = new URL(webUrl).origin

  return (req, callback) => {
    const origin = req.headers.origin
    callback(null, origin === undefined || origin === allowedOrigin)
  }
}
