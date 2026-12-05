import { monitorEventLoopDelay } from "node:perf_hooks"
import type { NextFunction, Request, RequestHandler, Response } from "express"
import {
  BackpressureError,
  type Bulkhead,
  type MetricsSink,
} from "@workspace/chassis"

// How far behind the event loop is running, as the 99th percentile of recent
// delay. A loop that cannot keep up means every request is already slow;
// accepting more only makes it worse.
export class EventLoopMonitor {
  private readonly histogram = monitorEventLoopDelay({ resolution: 20 })
  private timer: NodeJS.Timeout | undefined

  start(): void {
    this.histogram.enable()
    // Forget old spikes so a single stall does not shed traffic forever.
    this.timer = setInterval(() => this.histogram.reset(), 5_000)
    this.timer.unref()
  }

  stop(): void {
    this.histogram.disable()
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
  }

  get lagMs(): number {
    const value = this.histogram.percentile(99) / 1e6
    return Number.isFinite(value) ? value : 0
  }
}

export type BackPressureOptions = {
  // Caps concurrent requests; created with maxQueue 0 so overflow is refused
  // at once instead of waiting.
  bulkhead: Bulkhead
  lagMs: () => number
  maxLagMs: number
  metrics: MetricsSink
}

// Back pressure (system-design-primer: asynchronism): when the process is over
// capacity, refuse new requests immediately with 503 and Retry-After. A fast
// refusal costs almost nothing, and clients (or the load balancer) retry
// against a healthy instance, instead of every request queueing up and timing
// out.
export function backPressure(options: BackPressureOptions): RequestHandler {
  return async (
    _req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    if (options.lagMs() > options.maxLagMs) {
      options.metrics.count("requests_shed_total", { reason: "event_loop_lag" })
      throw new BackpressureError("event loop lag", 1)
    }

    let release: () => void
    try {
      release = await options.bulkhead.acquire()
    } catch (error) {
      if (error instanceof BackpressureError) {
        options.metrics.count("requests_shed_total", {
          reason: "in_flight_limit",
        })
      }
      throw error
    }

    // The slot is held until the response is done, whether it completed or
    // the client went away.
    res.once("close", release)
    next()
  }
}
