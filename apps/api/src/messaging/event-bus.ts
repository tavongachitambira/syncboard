import type { DomainEvent, DomainEventType } from "@workspace/shared"

export type EventListener = (event: DomainEvent) => void | Promise<void>

// Observer: parts of this process that want to know when something happened
// subscribe here instead of being called by the code that did it. The code
// that commits a change does not know who cares, and a new reaction (a metric,
// a cache invalidation) is a new subscriber, not an edit to the service.
//
// The bus is in-process and in-memory: a listener is told about events this
// process committed, once, after the transaction succeeded, and nothing is
// replayed after a crash. It is for reactions that can afford to miss an event
// (metrics, waking the relay). Anything that must happen goes through the
// outbox and the event stream instead.
export class EventBus {
  private readonly listeners = new Map<
    DomainEventType | "*",
    Set<EventListener>
  >()

  constructor(
    private readonly onListenerError: (
      error: unknown,
      event: DomainEvent
    ) => void = () => undefined
  ) {}

  // Returns the function that removes the subscription.
  subscribe(type: DomainEventType | "*", listener: EventListener): () => void {
    const set = this.listeners.get(type) ?? new Set<EventListener>()
    set.add(listener)
    this.listeners.set(type, set)
    return () => {
      set.delete(listener)
    }
  }

  // A failing listener is reported and skipped; it can neither stop the other
  // listeners nor fail the request that caused the event.
  publish(event: DomainEvent): void {
    const targets = [
      ...(this.listeners.get(event.type) ?? []),
      ...(this.listeners.get("*") ?? []),
    ]
    for (const listener of targets) {
      try {
        const result = listener(event)
        if (result instanceof Promise) {
          result.catch((error: unknown) => this.onListenerError(error, event))
        }
      } catch (error) {
        this.onListenerError(error, event)
      }
    }
  }
}
