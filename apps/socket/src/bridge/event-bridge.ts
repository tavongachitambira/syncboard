import {
  createContext,
  runWithContext,
  type MessageBroker,
  type MessageHandler,
  type MetricsSink,
  type Subscription,
} from "@workspace/chassis"
import {
  ConsumerGroup,
  EVENT_DEAD_LETTER_STREAM,
  EVENT_STREAM,
  parseDomainEvent,
  routeToSockets,
  type SocketAction,
} from "@workspace/shared"
import type { Logger } from "pino"
import type { RoomGateway } from "./gateway.js"

export type EventBridgeOptions = {
  broker: MessageBroker
  gateway: RoomGateway
  metrics: MetricsSink
  logger: Logger
  // Unique per process; instances of the socket server share one consumer
  // group, so each event is pushed by exactly one of them.
  instanceId: string
}

// Observer, across processes: the API publishes domain events and does not know
// who is listening; this bridge is one listener and turns events into pushes to
// connected clients. What an event means for sockets (which room, which event
// name, whether to evict someone) is the shared routing table, so the decision
// is the same wherever it is made and can be tested without a server.
//
// Delivery to a client is best effort and at least once: a retry can send an
// event twice, and an event published while no socket server was running is
// never replayed (the group starts at "latest": a client that reconnects reads
// current state from the API instead). Each message carries its eventId, which
// is what clients use to ignore a repeat.
export class EventBridge {
  private subscription: Subscription | undefined

  constructor(private readonly options: EventBridgeOptions) {}

  get running(): boolean {
    return this.subscription !== undefined
  }

  async start(): Promise<void> {
    const { broker, logger, instanceId, metrics } = this.options

    this.subscription = await broker.subscribe(
      {
        stream: EVENT_STREAM,
        group: ConsumerGroup.SOCKET_GATEWAY,
        consumer: instanceId,
        startFrom: "latest",
        deadLetterStream: EVENT_DEAD_LETTER_STREAM,
        onError: (error, message) => {
          metrics.count("socket_bridge_errors_total")
          logger.error({ error, messageId: message?.id }, "event bridge error")
        },
      },
      this.handle
    )
    logger.info({ group: ConsumerGroup.SOCKET_GATEWAY }, "event bridge started")
  }

  async stop(): Promise<void> {
    const subscription = this.subscription
    this.subscription = undefined
    await subscription?.stop()
  }

  private readonly handle: MessageHandler = async (message) => {
    const { metrics } = this.options

    // Unreadable or from a newer producer: nothing a retry could fix.
    const event = parseDomainEvent(message.fields["event"])
    if (event === null) {
      metrics.count("socket_bridge_skipped_total", { reason: "unreadable" })
      return
    }

    // Work done for an event continues the trace of the request behind it.
    await runWithContext(
      createContext({ traceparent: event.traceparent }),
      () => {
        for (const action of routeToSockets(event)) this.apply(action)
        return Promise.resolve()
      }
    )
    metrics.count("socket_bridge_events_total", { type: event.type })
  }

  private apply(action: SocketAction): void {
    const { gateway, metrics } = this.options

    switch (action.kind) {
      case "emit":
        gateway.emit(action.room, action.event, action.message)
        metrics.count("socket_bridge_actions_total", { action: "emit" })
        return
      case "disconnect":
        gateway.disconnect(action.room)
        metrics.count("socket_bridge_actions_total", { action: "disconnect" })
        return
    }
  }
}
