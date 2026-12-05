import type {
  IncomingMessage,
  RequestListener,
  ServerResponse,
} from "node:http"
import {
  isReady,
  presentedToken,
  tokenMatches,
  type HealthCheck,
  type PrometheusMetrics,
} from "@workspace/chassis"

export type HttpHandlerOptions = {
  // Readiness tree: Redis, the event bridge.
  readiness: HealthCheck
  // True once shutdown has begun, so /ready tells the load balancer to stop.
  isDraining: () => boolean
  metrics: PrometheusMetrics
  metricsEnabled: boolean
  internalToken: string | undefined
  production: boolean
}

function send(
  res: ServerResponse,
  status: number,
  body: string,
  contentType = "application/json"
): void {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
  })
  res.end(body)
}

const sendJson = (res: ServerResponse, status: number, body: unknown): void =>
  send(res, status, JSON.stringify(body))

// What an operator or an orchestrator asks of the socket server. Anything under
// /socket is answered by Socket.IO before it gets here.
export function createHttpHandler(
  options: HttpHandlerOptions
): RequestListener {
  const presented = (req: IncomingMessage): string | undefined =>
    presentedToken((name) => {
      const value = req.headers[name]
      return Array.isArray(value) ? value[0] : value
    })

  // Same rule as the API: with a token configured only its holder gets in; in
  // production without one the route does not exist; elsewhere it is open.
  const isPrivileged = (req: IncomingMessage): boolean =>
    options.internalToken === undefined
      ? !options.production
      : tokenMatches(presented(req), options.internalToken)

  const handle = async (
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> => {
    const path = (req.url ?? "").split("?")[0]
    if (req.method !== "GET") {
      send(res, 404, "")
      return
    }

    switch (path) {
      // Liveness: the process answers. It checks no dependency on purpose, so a
      // Redis outage does not get every instance restarted.
      case "/health":
        sendJson(res, 200, { status: "healthy" })
        return

      // Readiness: should this instance receive connections? 503 while draining
      // or when Redis is down; the per-dependency detail is only for a caller
      // that holds the internal token.
      case "/ready": {
        if (options.isDraining()) {
          sendJson(res, 503, { status: "draining" })
          return
        }
        const result = await options.readiness.check()
        sendJson(
          res,
          isReady(result) ? 200 : 503,
          isPrivileged(req) ? result : { status: result.status }
        )
        return
      }

      case "/metrics": {
        if (!options.metricsEnabled) break
        if (options.internalToken === undefined && options.production) break
        if (!isPrivileged(req)) {
          sendJson(res, 401, {
            success: false,
            error: {
              code: "INVALID_TOKEN",
              message: "Invalid internal token.",
            },
          })
          return
        }
        send(
          res,
          200,
          await options.metrics.render(),
          options.metrics.contentType
        )
        return
      }
    }
    send(res, 404, "")
  }

  return (req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, "")
      else res.end()
    })
  }
}
