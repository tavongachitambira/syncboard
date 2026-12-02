import { withTimeout } from "../resilience/timeout.ts"

export type HealthStatus = "up" | "degraded" | "down"

export type HealthResult = {
  name: string
  status: HealthStatus
  durationMs: number
  details?: Record<string, unknown>
  error?: string
  // Present on a composite: the results of its children.
  checks?: HealthResult[]
}

// Composite pattern: a single probe and a group of probes are used the same
// way, so readiness can be one tree (database, redis, event pipeline...) that
// reports as a whole and also per part.
export interface HealthCheck {
  readonly name: string
  check(): Promise<HealthResult>
}

export type ProbeOptions = {
  timeoutMs?: number
  // A failing non-critical probe makes the service "degraded", not "down":
  // it still takes traffic. Use for optimisations such as the cache.
  critical?: boolean
}

export class ProbeCheck implements HealthCheck {
  private readonly critical: boolean
  private readonly timeoutMs: number

  constructor(
    readonly name: string,
    private readonly probe: () => Promise<Record<string, unknown> | void>,
    options: ProbeOptions = {}
  ) {
    this.critical = options.critical ?? true
    this.timeoutMs = options.timeoutMs ?? 2_000
  }

  async check(): Promise<HealthResult> {
    const startedAt = performance.now()
    try {
      const details = await withTimeout(this.probe, this.timeoutMs, this.name)
      return {
        name: this.name,
        status: "up",
        durationMs: elapsed(startedAt),
        ...(details !== undefined && { details }),
      }
    } catch (error) {
      return {
        name: this.name,
        status: this.critical ? "down" : "degraded",
        durationMs: elapsed(startedAt),
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }
}

export class CompositeHealthCheck implements HealthCheck {
  private readonly children: HealthCheck[]

  constructor(
    readonly name: string,
    children: HealthCheck[] = []
  ) {
    this.children = [...children]
  }

  add(child: HealthCheck): this {
    this.children.push(child)
    return this
  }

  async check(): Promise<HealthResult> {
    const startedAt = performance.now()
    const checks = await Promise.all(
      this.children.map((child) => child.check())
    )

    // down beats degraded beats up.
    const status: HealthStatus = checks.some(
      (result) => result.status === "down"
    )
      ? "down"
      : checks.some((result) => result.status === "degraded")
        ? "degraded"
        : "up"

    return { name: this.name, status, durationMs: elapsed(startedAt), checks }
  }
}

// Readiness answers "should I receive traffic?": degraded still does.
export function isReady(result: HealthResult): boolean {
  return result.status !== "down"
}

function elapsed(startedAt: number): number {
  return Math.round((performance.now() - startedAt) * 100) / 100
}
