import type { NextFunction, Request, RequestHandler, Response } from "express"
import type { MetricsSink } from "@workspace/chassis"
import type { Logger } from "pino"

// The route pattern ("/api/v1/incidents/:incidentId"), never the concrete URL,
// so ids do not explode the number of metric series.
export function routeLabel(req: Request): string {
  const route: unknown = req.route
  if (
    typeof route === "object" &&
    route !== null &&
    "path" in route &&
    typeof route.path === "string"
  ) {
    return `${req.baseUrl}${route.path === "/" ? "" : route.path}` || "/"
  }
  return "unmatched"
}

const QUIET_PATHS = new Set(["/health", "/ready", "/metrics"])

// One log line and two metrics per request: http_requests_total and
// http_request_duration_seconds (observability.md). Uses `close` rather than
// `finish` so requests the client abandoned are counted too.
export function requestObserver(
  logger: Logger,
  metrics: MetricsSink
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const startedAt = process.hrtime.bigint()

    res.once("close", () => {
      const seconds = Number(process.hrtime.bigint() - startedAt) / 1e9
      const route = routeLabel(req)
      const status = res.statusCode

      metrics.count("http_requests_total", {
        method: req.method,
        route,
        status: String(status),
      })
      metrics.observe("http_request_duration_seconds", seconds, {
        method: req.method,
        route,
        status: String(status),
      })

      const fields = {
        method: req.method,
        route,
        status,
        durationMs: Math.round(seconds * 1000 * 100) / 100,
        aborted: !res.writableFinished,
      }
      if (QUIET_PATHS.has(req.path)) logger.debug(fields, "request completed")
      else if (status >= 500) logger.warn(fields, "request completed")
      else logger.info(fields, "request completed")
    })

    next()
  }
}
