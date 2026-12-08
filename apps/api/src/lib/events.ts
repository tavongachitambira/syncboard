import { EventBus } from "../messaging/event-bus.js"
import { OutboxWriter } from "../messaging/outbox.js"
import { UnitOfWork } from "../messaging/unit-of-work.js"
import { logger } from "./logger.js"
import { metrics } from "./metrics.js"
import { prisma } from "./prisma.js"

// Observer: services announce what happened to this bus and never know who
// listens. In-process listeners run after the transaction committed; the
// outbox (below) carries the same events to other processes.
export const eventBus = new EventBus((error, event) =>
  logger.error(
    { error, eventId: event.id, type: event.type },
    "event listener failed"
  )
)

eventBus.subscribe("*", (event) => {
  metrics.count("domain_events_total", { type: event.type })
})

// Business metrics (observability.md). A reaction that may miss an event after
// a crash is exactly what the in-process bus is for.
eventBus.subscribe("incident.created", () => {
  metrics.count("incidents_created_total")
})
eventBus.subscribe("incident.resolved", () => {
  metrics.count("incidents_resolved_total")
})

export const outboxWriter = new OutboxWriter()

// The one way a service changes state: a transaction that also records the
// audit trail and the domain events.
export const unitOfWork = new UnitOfWork(prisma, outboxWriter, eventBus)
