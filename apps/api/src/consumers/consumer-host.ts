import type {
  MessageBroker,
  MetricsSink,
  Subscription,
} from "@workspace/chassis"
import { EVENT_DEAD_LETTER_STREAM, EVENT_STREAM } from "@workspace/shared"
import type { Logger } from "pino"
import type { EventConsumer } from "./event-consumer.js"

export type ConsumerHostOptions = {
  broker: MessageBroker
  consumers: readonly EventConsumer[]
  // Unique per process: consumers in a group share the stream's messages, and
  // the broker tells instances apart by this.
  instanceId: string
  logger: Logger
  metrics: MetricsSink
  // Tries in this process before a message is left for redelivery.
  attempts?: number
  // Redeliveries after which a message goes to the dead-letter stream.
  maxDeliveries?: number
  // A message pending this long is presumed abandoned and is claimed again.
  claimIdleMs?: number
}

// Subscribes each consumer to the event stream under its own group name. Every
// group receives every event (publish/subscribe between groups); the instances
// inside one group share the work (competing consumers), so adding API
// instances adds throughput without anyone handling an event twice.
export class ConsumerHost {
  private subscriptions: Subscription[] = []

  constructor(private readonly options: ConsumerHostOptions) {}

  async start(): Promise<void> {
    const { broker, logger, metrics } = this.options

    for (const consumer of this.options.consumers) {
      const subscription = await broker.subscribe(
        {
          stream: EVENT_STREAM,
          group: consumer.name,
          consumer: this.options.instanceId,
          deadLetterStream: EVENT_DEAD_LETTER_STREAM,
          ...(this.options.attempts !== undefined && {
            attempts: this.options.attempts,
          }),
          ...(this.options.maxDeliveries !== undefined && {
            maxDeliveries: this.options.maxDeliveries,
          }),
          ...(this.options.claimIdleMs !== undefined && {
            claimIdleMs: this.options.claimIdleMs,
          }),
          onError: (error, message) => {
            metrics.count("consumer_errors_total", { consumer: consumer.name })
            logger.error(
              { error, consumer: consumer.name, messageId: message?.id },
              "event consumer failed"
            )
          },
        },
        consumer.handler
      )
      this.subscriptions.push(subscription)
    }
    logger.info(
      { consumers: this.options.consumers.map((consumer) => consumer.name) },
      "event consumers started"
    )
  }

  async stop(): Promise<void> {
    const subscriptions = this.subscriptions
    this.subscriptions = []
    await Promise.all(subscriptions.map((subscription) => subscription.stop()))
  }
}
