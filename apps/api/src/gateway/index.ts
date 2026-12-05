import type { RequestHandler } from "express"
import { requestContext } from "./context.js"
import { securityHeaders } from "./security-headers.js"
import { requestObserver } from "./request-observer.js"
import type { Logger } from "pino"
import type { MetricsSink } from "@workspace/chassis"

// API gateway (microservices.io: API Gateway), in process. Every request
// passes the same ordered chain of links before it reaches a route; a link
// either handles the request itself (refuses it) or passes it on, which is
// the Chain of Responsibility. The reverse proxy in front (docker/nginx.conf)
// does the parts that belong outside the process: TLS, compression, coarse
// connection limits.
export type GatewayLink = {
  name: string
  handler: RequestHandler
}

export type EdgeDependencies = {
  logger: Logger
  metrics: MetricsSink
}

// Links that run for every request, including probes: identify the request,
// harden the response, record what happened to it.
export function edgeLinks(deps: EdgeDependencies): GatewayLink[] {
  return [
    { name: "request-context", handler: requestContext },
    { name: "security-headers", handler: securityHeaders },
    {
      name: "request-observer",
      handler: requestObserver(deps.logger, deps.metrics),
    },
  ]
}
