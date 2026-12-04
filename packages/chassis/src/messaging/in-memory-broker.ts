import type {
  BrokerMessage,
  MessageBroker,
  MessageHandler,
  PublishOptions,
  SubscribeOptions,
  Subscription,
} from "./broker.ts"

type Entry = { id: string; fields: Record<string, string> }

type Group = {
  options: SubscribeOptions
  handler: MessageHandler
  // Index of the next entry this group has not delivered yet.
  cursor: number
  // 1 while an entry is being handled: delivered but not yet acknowledged.
  inFlight: number
  running: boolean
  again: boolean
}

// In-process broker with the same contract as the Redis one (consumer groups,
// at-least-once delivery, retries, dead-lettering), for unit tests and for
// running a service without Redis. It does not cross processes.
export class InMemoryBroker implements MessageBroker {
  private readonly streams = new Map<string, Entry[]>()
  private readonly groups = new Map<string, Group>()
  private readonly running = new Set<Promise<void>>()
  private sequence = 0

  publish(
    stream: string,
    fields: Record<string, string>,
    options: PublishOptions = {}
  ): Promise<string> {
    const entries = this.streams.get(stream) ?? []
    this.sequence += 1
    const id = `${Date.now()}-${this.sequence}`
    entries.push({ id, fields })
    if (options.maxLength !== undefined && entries.length > options.maxLength) {
      entries.splice(0, entries.length - options.maxLength)
    }
    this.streams.set(stream, entries)

    for (const [key, group] of this.groups) {
      if (key.startsWith(`${stream}\u0000`)) this.kick(stream, group)
    }
    return Promise.resolve(id)
  }

  length(stream: string): Promise<number> {
    return Promise.resolve(this.streams.get(stream)?.length ?? 0)
  }

  backlog(stream: string): Promise<number> {
    const length = this.streams.get(stream)?.length ?? 0
    let worst = 0
    for (const [key, group] of this.groups) {
      if (key.startsWith(`${stream}\u0000`)) {
        worst = Math.max(worst, length - group.cursor + group.inFlight)
      }
    }
    return Promise.resolve(worst)
  }

  // Everything published to a stream, for assertions.
  entries(stream: string): Entry[] {
    return [...(this.streams.get(stream) ?? [])]
  }

  subscribe(
    options: SubscribeOptions,
    handler: MessageHandler
  ): Promise<Subscription> {
    const key = `${options.stream}\u0000${options.group}`
    const group: Group = {
      options,
      handler,
      cursor:
        options.startFrom === "latest"
          ? (this.streams.get(options.stream)?.length ?? 0)
          : 0,
      inFlight: 0,
      running: false,
      again: false,
    }
    this.groups.set(key, group)
    this.kick(options.stream, group)

    return Promise.resolve({
      stop: async () => {
        this.groups.delete(key)
        await this.idle()
      },
    })
  }

  // Resolves once every subscription has caught up with what was published.
  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.all([...this.running])
  }

  async close(): Promise<void> {
    this.groups.clear()
    await this.idle()
  }

  private kick(stream: string, group: Group): void {
    if (group.running) {
      group.again = true
      return
    }
    group.running = true

    const pump = (async () => {
      do {
        group.again = false
        await this.drain(stream, group)
      } while (group.again)
      group.running = false
    })()

    this.running.add(pump)
    void pump.finally(() => this.running.delete(pump))
  }

  private async drain(stream: string, group: Group): Promise<void> {
    const entries = this.streams.get(stream) ?? []
    const { attempts = 3, maxDeliveries = 5, deadLetterStream } = group.options

    while (group.cursor < entries.length) {
      const entry = entries[group.cursor]
      group.cursor += 1
      if (entry === undefined) continue

      group.inFlight = 1
      let failure: unknown
      let delivered = 0
      for (
        let attempt = 1;
        attempt <= Math.max(attempts, maxDeliveries);
        attempt++
      ) {
        delivered = attempt
        const message: BrokerMessage = {
          id: entry.id,
          stream,
          fields: entry.fields,
          deliveries: attempt,
        }
        try {
          await group.handler(message)
          failure = undefined
          break
        } catch (error) {
          failure = error
          group.options.onError?.(error, message)
        }
      }

      if (failure !== undefined && deadLetterStream !== undefined) {
        await this.publish(deadLetterStream, {
          originalId: entry.id,
          group: group.options.group,
          deliveries: String(delivered),
          ...entry.fields,
        })
      }
      group.inFlight = 0
    }
  }
}
