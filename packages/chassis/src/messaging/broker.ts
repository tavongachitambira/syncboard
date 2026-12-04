// Messaging port. Application code talks to this interface; adapters connect
// it to a real system (Redis Streams) or to memory for tests.

export type BrokerMessage = {
  // Broker-assigned id, unique and ordered within a stream.
  id: string
  stream: string
  fields: Record<string, string>
  // How many times this message has been handed to a consumer, this one
  // included. Above 1 means a retry.
  deliveries: number
}

export type PublishOptions = {
  // Approximate cap on stream length; the oldest entries beyond it are trimmed.
  // A hard safety net, not a substitute for back pressure on the publisher.
  maxLength?: number
}

export type SubscribeOptions = {
  stream: string
  // Consumers in one group share the work: each message goes to one of them.
  group: string
  // Unique per process within the group.
  consumer: string
  // Where a group that does not exist yet starts reading. "beginning" (the
  // default) delivers everything still in the stream, so a consumer deployed
  // after the producer misses nothing. "latest" delivers only what is published
  // from now on, for consumers (live UI updates) to which history is stale.
  // Ignored when the group already exists: it resumes where it left off.
  startFrom?: "beginning" | "latest"
  batchSize?: number
  blockMs?: number
  // Tries in this process before leaving the message for a later redelivery.
  attempts?: number
  // A message pending longer than this is presumed abandoned (consumer died or
  // gave up) and is claimed for redelivery.
  claimIdleMs?: number
  claimIntervalMs?: number
  // Redeliveries after which a message is moved to the dead-letter stream
  // instead of being tried again (a poison message must not block the group).
  maxDeliveries?: number
  deadLetterStream?: string
  onError?: (error: unknown, message?: BrokerMessage) => void
}

export type Subscription = {
  stop(): Promise<void>
}

export type MessageHandler = (message: BrokerMessage) => Promise<void>

export interface MessageBroker {
  publish(
    stream: string,
    fields: Record<string, string>,
    options?: PublishOptions
  ): Promise<string>
  // Entries currently retained in the stream. A stream keeps entries after they
  // are acknowledged until they are trimmed, so this is a size, not a backlog.
  length(stream: string): Promise<number>
  // How far the slowest consumer group is behind: entries not yet delivered
  // plus entries delivered but not yet acknowledged. A publisher compares it
  // with a high watermark to decide whether to keep publishing (back pressure).
  backlog(stream: string): Promise<number>
  // Delivery is at-least-once: a handler may see the same message twice and
  // must be idempotent.
  subscribe(
    options: SubscribeOptions,
    handler: MessageHandler
  ): Promise<Subscription>
  close(): Promise<void>
}
