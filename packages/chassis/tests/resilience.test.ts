import { describe, expect, it, vi } from "vitest"
import {
  Bulkhead,
  BackpressureError,
  CircuitBreaker,
  CircuitOpenError,
  ExponentialBackoff,
  FixedBackoff,
  TimeoutError,
  withRetry,
  withTimeout,
  type MetricsSink,
} from "../src/index.ts"

const boom = (): Promise<never> => Promise.reject(new Error("boom"))
const ok = (): Promise<string> => Promise.resolve("ok")

function newBreaker(overrides: { isFailure?: (e: unknown) => boolean } = {}) {
  const clock = { now: 0 }
  const gauges: number[] = []
  const metrics: MetricsSink = {
    count: () => undefined,
    gauge: (_name, value) => void gauges.push(value),
    observe: () => undefined,
  }
  const breaker = new CircuitBreaker({
    name: "test",
    failureThreshold: 3,
    resetTimeoutMs: 1_000,
    now: () => clock.now,
    metrics,
    ...overrides,
  })
  return { breaker, clock, gauges }
}

async function trip(breaker: CircuitBreaker): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await expect(breaker.execute(boom)).rejects.toThrow("boom")
  }
}

describe("CircuitBreaker (State pattern)", () => {
  it("stays closed below the failure threshold and resets on success", async () => {
    const { breaker } = newBreaker()
    await expect(breaker.execute(boom)).rejects.toThrow("boom")
    await expect(breaker.execute(boom)).rejects.toThrow("boom")
    await breaker.execute(ok)
    await expect(breaker.execute(boom)).rejects.toThrow("boom")
    await expect(breaker.execute(boom)).rejects.toThrow("boom")
    expect(breaker.status).toBe("closed")
  })

  it("opens after the threshold and rejects fast without calling the dependency", async () => {
    const { breaker } = newBreaker()
    await trip(breaker)
    expect(breaker.status).toBe("open")

    const dependency = vi.fn(ok)
    await expect(breaker.execute(dependency)).rejects.toBeInstanceOf(
      CircuitOpenError
    )
    expect(dependency).not.toHaveBeenCalled()
  })

  it("reports how long until the next probe", async () => {
    const { breaker, clock } = newBreaker()
    await trip(breaker)
    clock.now = 400
    const error = await breaker.execute(ok).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CircuitOpenError)
    expect((error as CircuitOpenError).retryAfterMs).toBe(600)
  })

  it("lets one probe through after the reset timeout and closes on success", async () => {
    const { breaker, clock } = newBreaker()
    await trip(breaker)
    clock.now = 1_000

    await expect(breaker.execute(ok)).resolves.toBe("ok")
    expect(breaker.status).toBe("closed")
  })

  it("reopens, restarting the timer, when the probe fails", async () => {
    const { breaker, clock } = newBreaker()
    await trip(breaker)
    clock.now = 1_000
    await expect(breaker.execute(boom)).rejects.toThrow("boom")
    expect(breaker.status).toBe("open")

    clock.now = 1_500
    await expect(breaker.execute(ok)).rejects.toBeInstanceOf(CircuitOpenError)
    clock.now = 2_000
    await expect(breaker.execute(ok)).resolves.toBe("ok")
  })

  it("admits only one concurrent probe while half-open", async () => {
    const { breaker, clock } = newBreaker()
    await trip(breaker)
    clock.now = 1_000

    let finishProbe: (value: string) => void = () => undefined
    const probe = breaker.execute(
      () => new Promise<string>((resolve) => (finishProbe = resolve))
    )
    expect(breaker.status).toBe("half-open")
    await expect(breaker.execute(ok)).rejects.toBeInstanceOf(CircuitOpenError)

    finishProbe("done")
    await expect(probe).resolves.toBe("done")
    expect(breaker.status).toBe("closed")
  })

  it("ignores results of calls admitted before the circuit opened", async () => {
    const { breaker } = newBreaker()
    let finishSlow: (value: string) => void = () => undefined
    const slow = breaker.execute(
      () => new Promise<string>((resolve) => (finishSlow = resolve))
    )
    await trip(breaker)
    expect(breaker.status).toBe("open")

    finishSlow("late")
    await slow
    expect(breaker.status).toBe("open")
  })

  it("does not count errors that prove the dependency answered", async () => {
    class NotFound extends Error {}
    const { breaker } = newBreaker({
      isFailure: (e) => !(e instanceof NotFound),
    })
    for (let i = 0; i < 10; i++) {
      await expect(
        breaker.execute(() => Promise.reject(new NotFound()))
      ).rejects.toBeInstanceOf(NotFound)
    }
    expect(breaker.status).toBe("closed")
  })

  it("publishes its state as a metric (0 closed, 1 half-open, 2 open)", async () => {
    const { breaker, clock, gauges } = newBreaker()
    await trip(breaker)
    clock.now = 1_000
    await breaker.execute(ok)
    expect(gauges).toEqual([0, 2, 1, 0])
  })

  it("wrap() guards a function with the same signature", async () => {
    const { breaker } = newBreaker()
    const add = breaker.wrap((a: number, b: number) => Promise.resolve(a + b))
    await expect(add(2, 3)).resolves.toBe(5)
  })
})

describe("backoff strategies", () => {
  it("fixed backoff is constant", () => {
    const backoff = new FixedBackoff(250)
    expect([1, 2, 5].map(() => backoff.delayMs())).toEqual([250, 250, 250])
  })

  it("exponential backoff doubles and caps", () => {
    const backoff = new ExponentialBackoff({
      baseMs: 100,
      maxMs: 1_000,
      jitter: "none",
    })
    expect([1, 2, 3, 4, 5, 6].map((n) => backoff.delayMs(n))).toEqual([
      100, 200, 400, 800, 1_000, 1_000,
    ])
  })

  it("full jitter spreads over [0, delay]", () => {
    const at = (random: number) =>
      new ExponentialBackoff({
        baseMs: 100,
        maxMs: 1_000,
        jitter: "full",
        random: () => random,
      }).delayMs(3)
    expect(at(0)).toBe(0)
    expect(at(0.5)).toBe(200)
    expect(at(0.999)).toBeLessThan(400)
  })

  it("equal jitter keeps at least half of the delay", () => {
    const backoff = new ExponentialBackoff({
      baseMs: 100,
      maxMs: 1_000,
      jitter: "equal",
      random: () => 0,
    })
    expect(backoff.delayMs(1)).toBe(50)
  })
})

describe("withRetry (Decorator)", () => {
  const noSleep = vi.fn(() => Promise.resolve())

  it("retries until the call succeeds", async () => {
    let calls = 0
    const result = await withRetry(
      () => (++calls < 3 ? boom() : Promise.resolve("done")),
      { attempts: 5, backoff: new FixedBackoff(1), sleep: noSleep }
    )
    expect(result).toBe("done")
    expect(calls).toBe(3)
  })

  it("gives up after the configured attempts and rethrows the last error", async () => {
    const fn = vi.fn(boom)
    await expect(
      withRetry(fn, {
        attempts: 3,
        backoff: new FixedBackoff(1),
        sleep: noSleep,
      })
    ).rejects.toThrow("boom")
    expect(fn).toHaveBeenCalledTimes(3)
  })

  it("does not retry errors that retrying cannot fix", async () => {
    const fn = vi.fn(boom)
    await expect(
      withRetry(fn, { attempts: 5, retryIf: () => false, sleep: noSleep })
    ).rejects.toThrow("boom")
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it("waits the strategy's delay between attempts", async () => {
    const delays: number[] = []
    await withRetry(boom, {
      attempts: 4,
      backoff: new ExponentialBackoff({
        baseMs: 10,
        maxMs: 1_000,
        jitter: "none",
      }),
      sleep: (ms) => {
        delays.push(ms)
        return Promise.resolve()
      },
    }).catch(() => undefined)
    expect(delays).toEqual([10, 20, 40])
  })
})

describe("withTimeout", () => {
  it("resolves with the result when fast enough", async () => {
    await expect(withTimeout(ok(), 50)).resolves.toBe("ok")
  })

  it("rejects with TimeoutError when too slow", async () => {
    const slow = new Promise<string>((resolve) => setTimeout(resolve, 200))
    await expect(withTimeout(slow, 10, "slow thing")).rejects.toBeInstanceOf(
      TimeoutError
    )
  })
})

describe("Bulkhead (back pressure)", () => {
  it("refuses work beyond capacity immediately when there is no queue", async () => {
    const bulkhead = new Bulkhead({ name: "api", maxConcurrent: 2 })
    const first = await bulkhead.acquire()
    await bulkhead.acquire()
    await expect(bulkhead.acquire()).rejects.toBeInstanceOf(BackpressureError)

    first()
    const again = await bulkhead.acquire()
    expect(bulkhead.inFlight).toBe(2)
    again()
  })

  it("queues up to maxQueue and hands slots over in order", async () => {
    const bulkhead = new Bulkhead({
      name: "api",
      maxConcurrent: 1,
      maxQueue: 1,
    })
    const release = await bulkhead.acquire()

    const order: string[] = []
    const queued = bulkhead.run(() => {
      order.push("queued ran")
      return Promise.resolve()
    })
    await expect(bulkhead.acquire()).rejects.toBeInstanceOf(BackpressureError)
    expect(bulkhead.queued).toBe(1)

    release()
    await queued
    expect(order).toEqual(["queued ran"])
    expect(bulkhead.inFlight).toBe(0)
  })

  it("release is idempotent", async () => {
    const bulkhead = new Bulkhead({ name: "api", maxConcurrent: 1 })
    const release = await bulkhead.acquire()
    release()
    release()
    expect(bulkhead.inFlight).toBe(0)
  })
})
