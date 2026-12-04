// Names shared by everything that produces or consumes domain events.

// The stream the outbox relay publishes to. Redis Streams, one stream for all
// event types: consumers pick what they need.
export const EVENT_STREAM = "syncboard.events"

// Messages that kept failing are parked here for a human instead of blocking
// the consumer group.
export const EVENT_DEAD_LETTER_STREAM = "syncboard.events.dlq"

// One consumer group per independent reaction to events. Each group receives
// every event; instances of the same service share a group so each event is
// handled once per group.
export const ConsumerGroup = {
  AUDIT: "audit",
  STATS: "stats",
  NOTIFICATIONS: "notifications",
  SESSIONS: "sessions",
  SOCKET_GATEWAY: "socket-gateway",
} as const
export type ConsumerGroup = (typeof ConsumerGroup)[keyof typeof ConsumerGroup]

// Socket.IO room names. Colons appear only in room names, never in event names.
export const Rooms = {
  organization: (organizationId: string): string =>
    `organization:${organizationId}`,
  incident: (incidentId: string): string => `incident:${incidentId}`,
  // Private to one user: personal notifications must not reach the whole org.
  user: (userId: string): string => `user:${userId}`,
} as const
