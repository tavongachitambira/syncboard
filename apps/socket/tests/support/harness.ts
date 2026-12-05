import type { AddressInfo } from "node:net"
import {
  InMemoryBroker,
  PrometheusMetrics,
  ProbeCheck,
  type Labels,
  type MetricsSink,
} from "@workspace/chassis"
import {
  ACCESS_TOKEN_COOKIE,
  EVENT_STREAM,
  type DomainEvent,
} from "@workspace/shared"
import { buildEvent, incidentSnapshot, uuid } from "@workspace/shared/testing"
import pino from "pino"
import {
  io as connectClient,
  type Socket as ClientSocket,
} from "socket.io-client"
import { EventBridge } from "../../src/bridge/event-bridge.js"
import { SocketIoGateway } from "../../src/bridge/gateway.js"
import { createHttpHandler } from "../../src/http/handler.js"
import { createSocketServer } from "../../src/socket-server.js"
import { createKeys, signToken, type TestUser } from "./tokens.js"

export const WEB_URL = "http://localhost:3000"

export class RecordingMetrics implements MetricsSink {
  readonly counts: { name: string; labels: Labels; value: number }[] = []

  count(name: string, labels: Labels = {}, value = 1): void {
    this.counts.push({ name, labels, value })
  }
  gauge(): void {}
  observe(): void {}

  total(name: string, labels: Labels = {}): number {
    return this.counts
      .filter(
        (entry) =>
          entry.name === name &&
          Object.entries(labels).every(([k, v]) => entry.labels[k] === v)
      )
      .reduce((sum, entry) => sum + entry.value, 0)
  }
}

function tee(...sinks: MetricsSink[]): MetricsSink {
  return {
    count: (name, labels, value) => {
      for (const sink of sinks) sink.count(name, labels, value)
    },
    gauge: (name, value, labels) => {
      for (const sink of sinks) sink.gauge(name, value, labels)
    },
    observe: (name, value, labels) => {
      for (const sink of sinks) sink.observe(name, value, labels)
    },
  }
}

// The error code Socket.IO carries in connect_error's data.
function codeOf(error: Error): string | undefined {
  return "data" in error &&
    typeof error.data === "object" &&
    error.data !== null &&
    "code" in error.data &&
    typeof error.data.code === "string"
    ? error.data.code
    : undefined
}

export type Rejection = { message: string; code: string | undefined }

// A connected client that records everything the server pushes to it.
export class TestClient {
  readonly received: { event: string; data: unknown }[] = []

  constructor(
    readonly socket: ClientSocket,
    readonly who: TestUser
  ) {
    socket.onAny((event: string, data: unknown) => {
      this.received.push({ event, data })
    })
  }

  named(event: string): unknown[] {
    return this.received
      .filter((entry) => entry.event === event)
      .map((entry) => entry.data)
  }

  ack(event: string, payload: unknown): Promise<unknown> {
    return this.socket.timeout(2_000).emitWithAck(event, payload)
  }

  // Resolves with the disconnect reason; "io server disconnect" means the
  // server closed the connection.
  disconnected(timeoutMs = 3_000): Promise<string> {
    return new Promise((resolve, reject) => {
      if (this.socket.disconnected) {
        resolve("already disconnected")
        return
      }
      const timer = setTimeout(
        () => reject(new Error("Timed out waiting for the disconnect")),
        timeoutMs
      )
      this.socket.once("disconnect", (reason) => {
        clearTimeout(timer)
        resolve(reason)
      })
    })
  }

  async waitFor(
    predicate: () => boolean,
    what: string,
    timeoutMs = 3_000
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (!predicate()) {
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for ${what}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }

  close(): void {
    this.socket.close()
  }
}

export type HarnessOptions = {
  production?: boolean
  internalToken?: string
}

export type ConnectOptions = {
  // Use this token instead of signing one for the user.
  token?: string
  expiresInSeconds?: number
  headers?: Record<string, string>
}

export type Harness = Awaited<ReturnType<typeof startHarness>>

// The real server (HTTP, Socket.IO, authentication, rooms, the event bridge) on
// an ephemeral port, fed by an in-memory broker instead of Redis. Tests connect
// real clients and publish real events.
export async function startHarness(options: HarnessOptions = {}) {
  const keys = await createKeys()
  const broker = new InMemoryBroker()
  const recorded = new RecordingMetrics()
  const prometheus = new PrometheusMetrics({
    service: "socket-test",
    collectDefaults: false,
  })
  const metrics = tee(recorded, prometheus)
  const logger = pino({ level: "silent" })

  let draining = false
  let redisUp = true
  const { httpServer, io } = createSocketServer({
    webUrl: WEB_URL,
    publicKey: keys.publicPem,
    logger,
    metrics,
    httpHandler: createHttpHandler({
      readiness: new ProbeCheck("redis", () => {
        if (!redisUp) return Promise.reject(new Error("redis is down"))
        return Promise.resolve()
      }),
      isDraining: () => draining,
      metrics: prometheus,
      metricsEnabled: true,
      internalToken: options.internalToken,
      production: options.production ?? false,
    }),
  })

  await new Promise<void>((resolve) => httpServer.listen(0, resolve))
  const url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`

  const bridge = new EventBridge({
    broker,
    gateway: new SocketIoGateway(io),
    metrics,
    logger,
    instanceId: "test-instance",
  })
  await bridge.start()

  const sockets: ClientSocket[] = []

  function open(
    cookie: string | undefined,
    headers: Record<string, string>
  ): ClientSocket {
    const socket = connectClient(url, {
      path: "/socket",
      transports: ["websocket"],
      extraHeaders: { ...(cookie !== undefined && { cookie }), ...headers },
      forceNew: true,
      reconnection: false,
    })
    sockets.push(socket)
    return socket
  }

  const cookieFor = (token: string): string => `${ACCESS_TOKEN_COOKIE}=${token}`

  async function connect(
    who: TestUser,
    connectOptions: ConnectOptions = {}
  ): Promise<TestClient> {
    const token =
      connectOptions.token ??
      (await signToken(keys, who, connectOptions.expiresInSeconds))
    const socket = open(cookieFor(token), connectOptions.headers ?? {})
    const client = new TestClient(socket, who)
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve)
      socket.once("connect_error", reject)
    })
    return client
  }

  // Tries to connect and returns why the server refused. Fails if it did not.
  function attempt(
    attemptOptions: { cookie?: string; headers?: Record<string, string> } = {}
  ): Promise<Rejection> {
    const socket = open(attemptOptions.cookie, attemptOptions.headers ?? {})
    return new Promise((resolve, reject) => {
      socket.once("connect", () =>
        reject(new Error("Connected; expected the server to refuse"))
      )
      socket.once("connect_error", (error) =>
        resolve({ message: error.message, code: codeOf(error) })
      )
    })
  }

  function publish(event: DomainEvent): Promise<string> {
    return broker.publish(EVENT_STREAM, {
      event: JSON.stringify(event),
      type: event.type,
    })
  }

  // Resolves when everything published before this call, and meant for the
  // given clients, has been delivered. It publishes a marker to the
  // organization room and waits until each client has received it; the broker
  // handles events in order and each socket delivers in order, so anything sent
  // earlier has arrived by then. This is how a test shows that something was
  // NOT delivered without sleeping. Clients of another organization need a
  // call of their own.
  async function settle(
    organizationId: string,
    ...clients: TestClient[]
  ): Promise<void> {
    const marker = incidentSnapshot({ organizationId })
    await publish(
      buildEvent(
        "incident.created",
        { incident: marker, serviceOwnerId: uuid() },
        { organizationId, aggregateId: marker.id }
      )
    )
    await Promise.all(
      clients.map((client) =>
        client.waitFor(
          () =>
            client
              .named("incident.created")
              .some(
                (message) =>
                  typeof message === "object" &&
                  message !== null &&
                  "resourceId" in message &&
                  message.resourceId === marker.id
              ),
          "the settle marker"
        )
      )
    )
  }

  async function stop(): Promise<void> {
    for (const socket of sockets) socket.close()
    await bridge.stop()
    await new Promise<void>((resolve) => void io.close(() => resolve()))
  }

  return {
    url,
    broker,
    bridge,
    metrics: recorded,
    keys,
    connect,
    attempt,
    cookieFor,
    publish,
    settle,
    stop,
    // Room name -> ids of the sockets in it, as the server sees them.
    rooms: (): ReadonlyMap<string, ReadonlySet<string>> =>
      io.of("/").adapter.rooms,
    setDraining: (value: boolean): void => {
      draining = value
    },
    setRedisUp: (value: boolean): void => {
      redisUp = value
    },
  }
}
