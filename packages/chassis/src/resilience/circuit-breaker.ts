import { CircuitOpenError } from "../errors.ts"
import { noopMetrics, type MetricsSink } from "../observability/metrics.ts"

export type CircuitStateName = "closed" | "open" | "half-open"

export type CircuitBreakerOptions = {
  name: string
  // Consecutive failures that open the circuit.
  failureThreshold?: number
  // How long the circuit stays open before letting a probe through.
  resetTimeoutMs?: number
  // Concurrent probe calls allowed while half-open.
  halfOpenMaxCalls?: number
  // Successful probes needed to close again.
  halfOpenSuccesses?: number
  // Which errors mean "the dependency is unhealthy". Errors that return false
  // (a 404, a validation error) prove the dependency answered, so they count
  // as successes.
  isFailure?: (error: unknown) => boolean
  now?: () => number
  metrics?: MetricsSink
  onStateChange?: (
    name: string,
    from: CircuitStateName,
    to: CircuitStateName
  ) => void
}

// ── State pattern ────────────────────────────────────────────────────────────
// The breaker (the context) delegates every decision to its current state
// object. Each state decides how to admit a call, what a result means, and
// which state comes next.

export abstract class CircuitState {
  abstract readonly name: CircuitStateName

  // Throws CircuitOpenError to reject the call.
  abstract admit(): void
  abstract onSuccess(): void
  abstract onFailure(): void

  constructor(protected readonly breaker: CircuitBreaker) {}

  // A call admitted under an earlier state can finish after the breaker moved
  // on; its result must not influence the current state.
  protected get current(): boolean {
    return this.breaker.stateObject === this
  }
}

class ClosedState extends CircuitState {
  readonly name = "closed"
  private failures = 0

  admit(): void {
    // Closed circuits admit everything.
  }

  onSuccess(): void {
    if (this.current) this.failures = 0
  }

  onFailure(): void {
    if (!this.current) return
    this.failures += 1
    if (this.failures >= this.breaker.options.failureThreshold) {
      this.breaker.transition(new OpenState(this.breaker, this.breaker.now()))
    }
  }
}

class OpenState extends CircuitState {
  readonly name = "open"

  constructor(
    breaker: CircuitBreaker,
    private readonly openedAt: number
  ) {
    super(breaker)
  }

  admit(): void {
    const elapsed = this.breaker.now() - this.openedAt
    if (elapsed >= this.breaker.options.resetTimeoutMs) {
      // Time to probe: move to half-open and let HalfOpenState decide.
      const probe = new HalfOpenState(this.breaker)
      this.breaker.transition(probe)
      probe.admit()
      return
    }
    throw new CircuitOpenError(
      this.breaker.options.name,
      this.breaker.options.resetTimeoutMs - elapsed
    )
  }

  onSuccess(): void {
    // Late result from before the circuit opened.
  }

  onFailure(): void {
    // Late result from before the circuit opened.
  }
}

class HalfOpenState extends CircuitState {
  readonly name = "half-open"
  private inFlight = 0
  private successes = 0

  admit(): void {
    if (this.inFlight >= this.breaker.options.halfOpenMaxCalls) {
      throw new CircuitOpenError(this.breaker.options.name, 0)
    }
    this.inFlight += 1
  }

  onSuccess(): void {
    if (!this.current) return
    this.inFlight = Math.max(0, this.inFlight - 1)
    this.successes += 1
    if (this.successes >= this.breaker.options.halfOpenSuccesses) {
      this.breaker.transition(new ClosedState(this.breaker))
    }
  }

  onFailure(): void {
    if (!this.current) return
    // The dependency is still unhealthy: back to open, timer restarted.
    this.breaker.transition(new OpenState(this.breaker, this.breaker.now()))
  }
}

type ResolvedOptions = Required<
  Pick<
    CircuitBreakerOptions,
    | "name"
    | "failureThreshold"
    | "resetTimeoutMs"
    | "halfOpenMaxCalls"
    | "halfOpenSuccesses"
  >
>

// Circuit Breaker: stops calling a dependency that keeps failing, so callers
// fail fast instead of piling up behind timeouts, and so the dependency gets
// room to recover.
export class CircuitBreaker {
  readonly options: ResolvedOptions
  readonly now: () => number

  private state: CircuitState
  private readonly isFailure: (error: unknown) => boolean
  private readonly metrics: MetricsSink
  private readonly onStateChange: CircuitBreakerOptions["onStateChange"]

  constructor(options: CircuitBreakerOptions) {
    this.options = {
      name: options.name,
      failureThreshold: options.failureThreshold ?? 5,
      resetTimeoutMs: options.resetTimeoutMs ?? 30_000,
      halfOpenMaxCalls: options.halfOpenMaxCalls ?? 1,
      halfOpenSuccesses: options.halfOpenSuccesses ?? 1,
    }
    this.now = options.now ?? Date.now
    this.isFailure = options.isFailure ?? (() => true)
    this.metrics = options.metrics ?? noopMetrics
    this.onStateChange = options.onStateChange
    this.state = new ClosedState(this)
    this.publishState()
  }

  get status(): CircuitStateName {
    return this.state.name
  }

  // Exposed for the states, which compare themselves against it.
  get stateObject(): CircuitState {
    return this.state
  }

  transition(next: CircuitState): void {
    const from = this.state.name
    this.state = next
    this.publishState()
    this.onStateChange?.(this.options.name, from, next.name)
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    try {
      this.state.admit()
    } catch (error) {
      this.metrics.count("circuit_breaker_rejections_total", {
        circuit: this.options.name,
      })
      throw error
    }

    // Results are reported to the state that admitted the call.
    const admittedBy = this.state

    try {
      const result = await fn()
      admittedBy.onSuccess()
      return result
    } catch (error) {
      if (this.isFailure(error)) admittedBy.onFailure()
      else admittedBy.onSuccess()
      throw error
    }
  }

  // Decorator form: the same function, now guarded.
  wrap<Args extends unknown[], Result>(
    fn: (...args: Args) => Promise<Result>
  ): (...args: Args) => Promise<Result> {
    return (...args) => this.execute(() => fn(...args))
  }

  reset(): void {
    this.transition(new ClosedState(this))
  }

  private publishState(): void {
    const value = { closed: 0, "half-open": 1, open: 2 }[this.state.name]
    this.metrics.gauge("circuit_breaker_state", value, {
      circuit: this.options.name,
    })
  }
}
