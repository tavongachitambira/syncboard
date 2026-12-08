// A call was refused because the circuit for that dependency is open.
export class CircuitOpenError extends Error {
  constructor(
    public readonly circuit: string,
    public readonly retryAfterMs: number
  ) {
    super(`Circuit "${circuit}" is open`)
    this.name = "CircuitOpenError"
  }
}

// Work was refused to protect the process (too many in flight, queue full).
// The caller should back off and retry later.
export class BackpressureError extends Error {
  constructor(
    public readonly reason: string,
    public readonly retryAfterSeconds: number
  ) {
    super(`Backpressure: ${reason}`)
    this.name = "BackpressureError"
  }
}

export class TimeoutError extends Error {
  constructor(
    public readonly operation: string,
    public readonly timeoutMs: number
  ) {
    super(`${operation} timed out after ${timeoutMs}ms`)
    this.name = "TimeoutError"
  }
}
