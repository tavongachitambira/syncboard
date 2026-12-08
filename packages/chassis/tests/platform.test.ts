import { randomUUID } from "node:crypto"
import { Redis } from "ioredis"
import pino from "pino"
import { afterAll, describe, expect, it, vi } from "vitest"
import {
  CompositeHealthCheck,
  IdempotentConsumer,
  InMemoryInfrastructureFactory,
  Lifecycle,
  LogExceptionTracker,
  PrometheusMetrics,
  ProbeCheck,
  RedisServiceRegistry,
  fingerprintOf,
  isReady,
  loggerOptions,
  createContext,
  runWithContext,
  type BrokerMessage,
  type ProcessedStore,
} from "../src/index.ts"

const silent = pino({ level: "silent" })

describe("health checks (Composite)", () => {
  const up = (name: string) => new ProbeCheck(name, () => Promise.resolve())
  const down = (name: string, critical = true) =>
    new ProbeCheck(
      name,
      () => Promise.reject(new Error(`${name} unreachable`)),
      {
        critical,
      }
    )

  it("is up when every part is up", async () => {
    const result = await new CompositeHealthCheck("ready", [
      up("db"),
      up("redis"),
    ]).check()
    expect(result.status).toBe("up")
    expect(isReady(result)).toBe(true)
  })

  it("is down when a critical part is down, naming the culprit", async () => {
    const result = await new CompositeHealthCheck("ready", [
      up("db"),
      down("redis"),
    ]).check()
    expect(result.status).toBe("down")
    expect(isReady(result)).toBe(false)
    expect(result.checks?.find((c) => c.name === "redis")?.error).toBe(
      "redis unreachable"
    )
  })

  it("is only degraded when a non-critical part is down, and still ready", async () => {
    const result = await new CompositeHealthCheck("ready", [
      up("db"),
      down("cache", false),
    ]).check()
    expect(result.status).toBe("degraded")
    expect(isReady(result)).toBe(true)
  })

  it("nests: composites are checks too", async () => {
    const inner = new CompositeHealthCheck("storage", [
      up("db"),
      down("replica"),
    ])
    const result = await new CompositeHealthCheck("ready", [
      inner,
      up("x"),
    ]).check()
    expect(result.status).toBe("down")
    expect(result.checks?.[0]?.checks).toHaveLength(2)
  })

  it("treats a hung probe as down instead of hanging readiness", async () => {
    const hung = new ProbeCheck("hung", () => new Promise(() => undefined), {
      timeoutMs: 20,
    })
    const result = await hung.check()
    expect(result.status).toBe("down")
    expect(result.error).toMatch(/timed out/)
  })
})

describe("Lifecycle", () => {
  it("starts in order and stops in reverse order", async () => {
    const events: string[] = []
    const lifecycle = new Lifecycle({ logger: silent })
    for (const name of ["db", "redis", "http"]) {
      lifecycle.register({
        name,
        start: () => void events.push(`start ${name}`),
        stop: () => void events.push(`stop ${name}`),
      })
    }
    await lifecycle.start()
    await lifecycle.stop("test")
    expect(events).toEqual([
      "start db",
      "start redis",
      "start http",
      "stop http",
      "stop redis",
      "stop db",
    ])
  })

  it("reports draining as soon as shutdown begins, before hooks run", async () => {
    let drainingDuringStop: boolean | undefined
    const lifecycle = new Lifecycle({ logger: silent })
    lifecycle.register({
      name: "http",
      stop: () => {
        drainingDuringStop = lifecycle.draining
      },
    })
    await lifecycle.start()
    expect(lifecycle.draining).toBe(false)
    await lifecycle.stop("test")
    expect(drainingDuringStop).toBe(true)
  })

  it("keeps stopping the remaining hooks when one fails", async () => {
    const stopped: string[] = []
    const lifecycle = new Lifecycle({ logger: silent })
    lifecycle.register({ name: "a", stop: () => void stopped.push("a") })
    lifecycle.register({
      name: "b",
      stop: () => {
        throw new Error("b failed")
      },
    })
    lifecycle.register({ name: "c", stop: () => void stopped.push("c") })
    await lifecycle.start()
    await lifecycle.stop("test")
    expect(stopped).toEqual(["c", "a"])
  })

  it("is idempotent: a second stop() does not run the hooks again", async () => {
    const stop = vi.fn()
    const lifecycle = new Lifecycle({ logger: silent })
    lifecycle.register({ name: "x", stop })
    await lifecycle.start()
    await Promise.all([lifecycle.stop("a"), lifecycle.stop("b")])
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it("rolls back what already started when a later hook fails to start", async () => {
    const stopped: string[] = []
    const lifecycle = new Lifecycle({ logger: silent })
    lifecycle.register({
      name: "db",
      start: () => undefined,
      stop: () => void stopped.push("db"),
    })
    lifecycle.register({
      name: "http",
      start: () => {
        throw new Error("port in use")
      },
    })
    await expect(lifecycle.start()).rejects.toThrow("port in use")
    expect(stopped).toEqual(["db"])
  })

  it("waits the drain delay before closing anything", async () => {
    const lifecycle = new Lifecycle({ logger: silent, drainDelayMs: 60 })
    let stoppedAt = 0
    lifecycle.register({ name: "x", stop: () => void (stoppedAt = Date.now()) })
    await lifecycle.start()
    const began = Date.now()
    await lifecycle.stop("test")
    expect(stoppedAt - began).toBeGreaterThanOrEqual(50)
  })
})

describe("observability", () => {
  it("fingerprints errors by type and origin, not by message", () => {
    const make = (id: string): Error => {
      const error = new Error(`user ${id} not found`)
      error.stack = "Error: x\n    at lookup (/app/users.ts:10:5)"
      return error
    }
    expect(fingerprintOf(make("1"))).toBe(fingerprintOf(make("2")))
    expect(fingerprintOf(make("1"))).not.toBe(fingerprintOf(new TypeError("x")))
  })

  it("LogExceptionTracker logs with the fingerprint and counts by type", () => {
    const lines: Array<Record<string, unknown>> = []
    const logger = pino(
      { level: "info" },
      { write: (line: string) => void lines.push(JSON.parse(line)) }
    )
    const metrics = new PrometheusMetrics({
      service: "t",
      collectDefaults: false,
    })
    const id = new LogExceptionTracker(logger, metrics).capture(
      new RangeError("x"),
      {
        source: "test",
      }
    )
    expect(lines[0]).toMatchObject({ fingerprint: id, source: "test" })
  })

  it("renders Prometheus metrics with the service label", async () => {
    const metrics = new PrometheusMetrics({
      service: "api",
      collectDefaults: false,
    })
    metrics.count("http_requests_total", { method: "GET", status: "200" })
    metrics.gauge("outbox_pending", 7)
    metrics.observe("http_request_duration_seconds", 0.2, { route: "/x" })
    const text = await metrics.render()
    expect(text).toContain(
      'http_requests_total{method="GET",status="200",service="api"} 1'
    )
    expect(text).toContain('outbox_pending{service="api"} 7')
    expect(text).toContain("http_request_duration_seconds_bucket")
  })

  it("never lets a metrics mistake break the caller", () => {
    const onError = vi.fn()
    const metrics = new PrometheusMetrics({
      service: "t",
      collectDefaults: false,
      onError,
    })
    metrics.count("x_total", { a: "1" })
    expect(() => metrics.count("x_total", { b: "2" })).not.toThrow()
    expect(onError).toHaveBeenCalled()
  })

  it("stamps log lines with the request context", () => {
    const lines: Array<Record<string, unknown>> = []
    const logger = pino(
      loggerOptions({
        level: "info",
        service: "api",
        version: "1",
        environment: "test",
      }),
      { write: (line: string) => void lines.push(JSON.parse(line)) }
    )
    const context = createContext({ requestId: "req-1" })
    runWithContext(context, () => logger.info("inside"))
    logger.info("outside")

    expect(lines[0]).toMatchObject({
      service: "api",
      requestId: "req-1",
      traceId: context.traceId,
    })
    expect(lines[1]).not.toHaveProperty("traceId")
  })
})

describe("IdempotentConsumer (Template Method)", () => {
  type Event = { id: string; amount: number }

  // Stand-in for the Postgres-backed store: remembers (consumer, message) pairs.
  class MemoryStore implements ProcessedStore<{ total: number }> {
    readonly seen = new Set<string>()
    readonly state = { total: 0 }

    async runOnce(
      consumer: string,
      messageId: string,
      work: (tx: { total: number }) => Promise<void>
    ): Promise<boolean> {
      const key = `${consumer}:${messageId}`
      if (this.seen.has(key)) return false
      // All-or-nothing, like a database transaction.
      const draft = { ...this.state }
      await work(draft)
      Object.assign(this.state, draft)
      this.seen.add(key)
      return true
    }
  }

  class Summing extends IdempotentConsumer<Event, { total: number }> {
    readonly name = "summing"

    protected parse(message: BrokerMessage): Event | null {
      const { id, amount } = message.fields
      return id === undefined || amount === undefined
        ? null
        : { id, amount: Number(amount) }
    }

    protected process(event: Event, tx: { total: number }): Promise<void> {
      if (event.amount < 0) return Promise.reject(new Error("negative"))
      tx.total += event.amount
      return Promise.resolve()
    }
  }

  const message = (fields: Record<string, string>): BrokerMessage => ({
    id: "1-0",
    stream: "s",
    fields,
    deliveries: 1,
  })

  it("applies each event once however often it is delivered", async () => {
    const store = new MemoryStore()
    const consumer = new Summing(store)
    const delivery = message({ id: "e1", amount: "5" })

    expect(await consumer.handle(delivery)).toBe("processed")
    expect(await consumer.handle(delivery)).toBe("duplicate")
    expect(await consumer.handle(delivery)).toBe("duplicate")
    expect(store.state.total).toBe(5)
  })

  it("skips messages it cannot parse", async () => {
    const consumer = new Summing(new MemoryStore())
    expect(await consumer.handle(message({ junk: "x" }))).toBe("skipped")
  })

  it("does not record a message whose processing failed, so it is retried", async () => {
    const store = new MemoryStore()
    const consumer = new Summing(store)
    const bad = message({ id: "e2", amount: "-1" })

    await expect(consumer.handle(bad)).rejects.toThrow("negative")
    expect(store.seen.size).toBe(0)
    await expect(consumer.handle(bad)).rejects.toThrow("negative")
  })
})

describe("InfrastructureFactory (Abstract Factory)", () => {
  it("the in-memory family produces a working, consistent set of parts", async () => {
    const factory = new InMemoryInfrastructureFactory()
    const cache = factory.createCache()
    await cache.set("k", 1, 10)
    expect((await cache.get("k"))?.value).toBe(1)

    const limiter = factory.createRateLimiter(
      { kind: "fixed-window", limit: 1, windowSeconds: 60 },
      "t"
    )
    expect((await limiter.consume("a")).allowed).toBe(true)
    expect((await limiter.consume("a")).allowed).toBe(false)

    const broker = factory.createBroker()
    const seen: string[] = []
    await broker.subscribe({ stream: "s", group: "g", consumer: "c" }, (m) => {
      seen.push(m.fields["x"] ?? "")
      return Promise.resolve()
    })
    await broker.publish("s", { x: "1" })
    await vi.waitFor(() => expect(seen).toEqual(["1"]))
    await broker.close()
  })
})

const redisUrl = process.env["TEST_REDIS_URL"]

describe.skipIf(!redisUrl)("RedisServiceRegistry", () => {
  // The body of a skipped suite still runs, so connect only when a test does.
  const redis = new Redis(redisUrl ?? "redis://localhost:6379", {
    lazyConnect: true,
  })
  const service = `svc-${randomUUID().slice(0, 8)}`
  afterAll(async () => {
    const keys = await redis.keys(`registry:${service}:*`)
    if (keys.length > 0) await redis.del(...keys)
    await redis.quit()
  })

  const instance = (id: string) => ({
    name: service,
    instanceId: id,
    version: "1.0.0",
    startedAt: new Date().toISOString(),
  })

  it("discovers registered instances and forgets deregistered ones", async () => {
    const a = new RedisServiceRegistry(redis)
    const b = new RedisServiceRegistry(redis)
    await a.register(instance("a"))
    await b.register(instance("b"))

    const found = await a.discover(service)
    expect(found.map((i) => i.instanceId).sort()).toEqual(["a", "b"])

    await b.deregister()
    expect((await a.discover(service)).map((i) => i.instanceId)).toEqual(["a"])
    await a.deregister()
    expect(await a.discover(service)).toEqual([])
  })

  it("drops an instance that stopped heartbeating (crash)", async () => {
    const crashed = new RedisServiceRegistry(redis, {
      ttlSeconds: 1,
      heartbeatMs: 60_000,
    })
    await crashed.register(instance("crashed"))
    expect(await crashed.discover(service)).toHaveLength(1)
    await new Promise((resolve) => setTimeout(resolve, 1_200))
    expect(await crashed.discover(service)).toHaveLength(0)
    await crashed.deregister()
  })

  it("ignores names that could be used as a glob pattern", async () => {
    expect(await new RedisServiceRegistry(redis).discover("*")).toEqual([])
  })
})
