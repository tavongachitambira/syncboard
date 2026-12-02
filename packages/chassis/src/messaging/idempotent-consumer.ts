import type { BrokerMessage } from "./broker.ts"
import { noopMetrics, type MetricsSink } from "../observability/metrics.ts"

// Records that a consumer handled a message, in the same atomic step as the
// handler's own side effects. That atomicity is what makes redelivery safe: the
// effect and the "done" marker commit together or not at all.
export interface ProcessedStore<Tx> {
  // Runs `work` unless this consumer already handled this message. Resolves
  // true if it ran, false if the message was a duplicate.
  runOnce(
    consumer: string,
    messageId: string,
    work: (tx: Tx) => Promise<void>
  ): Promise<boolean>
}

export type ConsumerResult = "processed" | "duplicate" | "skipped"

// Template Method: handle() fixes the order of the steps (parse, deduplicate,
// process, record), and subclasses fill in the two steps that differ. The
// steps cannot be reordered or skipped by a subclass, so every consumer gets
// idempotency for free instead of re-implementing it.
export abstract class IdempotentConsumer<Event extends { id: string }, Tx> {
  // The consumer's identity: its consumer-group name and dedupe namespace.
  abstract readonly name: string

  constructor(
    private readonly store: ProcessedStore<Tx>,
    private readonly metrics: MetricsSink = noopMetrics
  ) {}

  // Step 1. Return null for a message this consumer must ignore (an event type
  // or version it does not understand); it is acknowledged without effect.
  protected abstract parse(message: BrokerMessage): Event | null

  // Step 2. Runs inside the same transaction that records the message as
  // processed.
  protected abstract process(event: Event, tx: Tx): Promise<void>

  // Optional hook around step 2, e.g. to restore tracing context.
  protected wrap(_event: Event, run: () => Promise<boolean>): Promise<boolean> {
    return run()
  }

  async handle(message: BrokerMessage): Promise<ConsumerResult> {
    const event = this.parse(message)
    if (event === null) {
      this.record("skipped")
      return "skipped"
    }

    const ran = await this.wrap(event, () =>
      this.store.runOnce(this.name, event.id, (tx) => this.process(event, tx))
    )

    const result: ConsumerResult = ran ? "processed" : "duplicate"
    this.record(result)
    return result
  }

  private record(result: ConsumerResult): void {
    this.metrics.count("consumer_messages_total", {
      consumer: this.name,
      result,
    })
  }
}
