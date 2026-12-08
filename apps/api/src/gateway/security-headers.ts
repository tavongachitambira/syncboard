import type { NextFunction, Request, Response } from "express"
import { env } from "../env.js"

const HSTS = "max-age=31536000; includeSubDomains"

// Headers that make browsers treat this origin as a JSON API and nothing else:
// no sniffing, no framing, no scripts or subresources if a response is ever
// rendered as a document. HSTS only in production, where TLS terminates in
// front of the API.
export function securityHeaders(
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  res.setHeader("X-Content-Type-Options", "nosniff")
  res.setHeader("X-Frame-Options", "DENY")
  res.setHeader("Referrer-Policy", "no-referrer")
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; frame-ancestors 'none'"
  )
  if (env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", HSTS)
  }
  next()
}

// Authenticated responses must not be stored by browsers or shared caches
// (the web app does its own caching).
export function noStore(
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  res.setHeader("Cache-Control", "no-store")
  next()
}
