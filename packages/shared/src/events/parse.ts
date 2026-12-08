import { domainEventSchema, type DomainEvent } from "./schemas.ts"

// Reads a domain event off the event stream. Returns null for anything this
// build cannot use: a missing field, malformed JSON, or an event from a newer
// producer (an unknown type or schema). Callers acknowledge such messages
// without acting on them, because no number of retries will make them parse and
// one of them must not hold up the messages behind it.
export function parseDomainEvent(raw: string | undefined): DomainEvent | null {
  if (raw === undefined) return null

  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null
  }
  const parsed = domainEventSchema.safeParse(json)
  return parsed.success ? parsed.data : null
}
