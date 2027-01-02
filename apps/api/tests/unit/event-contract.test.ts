import { readFileSync } from "node:fs"
import {
  acceptEvent,
  domainEventSchema,
  parseDomainEvent,
  Rooms,
  routeToSockets,
  SocketEvents,
  type DomainEvent,
} from "@workspace/shared"
import { describe, expect, it } from "vitest"
import { auditVisitor } from "../../src/visitors/audit.visitor.js"
import { notificationVisitor } from "../../src/visitors/notification.visitor.js"
import { statsVisitor } from "../../src/visitors/stats.visitor.js"

// tests/contract/events-v1.json holds one event of every type exactly as a
// producer wrote it at schemaVersion 1. Events outlive the code that wrote
// them (they sit in the outbox and the stream), so a later version of the
// schema must keep reading every one of them. Change the file only by ADDING
// types or by starting a v2 file; editing a v1 fixture to make a test pass
// means a breaking change is being hidden.

const raw: unknown = JSON.parse(
  readFileSync(new URL("../contract/events-v1.json", import.meta.url), "utf8")
)
if (typeof raw !== "object" || raw === null) throw new Error("bad fixture file")
const wire = new Map(Object.entries(raw))

const contractTypes: string[] = domainEventSchema.options.map(
  (option) => option.shape.type.value
)

function event(type: string): DomainEvent {
  const parsed = parseDomainEvent(JSON.stringify(wire.get(type)))
  if (parsed === null) throw new Error(`${type} fixture is not readable`)
  return parsed
}

describe("event contract (schemaVersion 1)", () => {
  it("has a fixture for every event type in the contract, and no others", () => {
    expect([...wire.keys()].sort()).toEqual([...contractTypes].sort())
  })

  it.each(contractTypes)(
    "%s: a v1 event is still readable, unchanged",
    (type) => {
      // Parsing neither rejects it nor drops or adds a field.
      expect(JSON.parse(JSON.stringify(event(type)))).toEqual(wire.get(type))
    }
  )

  it.each(contractTypes)("%s: every consumer handles it", (type) => {
    const subject = event(type)

    expect(() => acceptEvent(subject, auditVisitor)).not.toThrow()
    expect(() => acceptEvent(subject, statsVisitor)).not.toThrow()
    expect(() => acceptEvent(subject, notificationVisitor)).not.toThrow()
    expect(() => routeToSockets(subject)).not.toThrow()
  })

  describe("a tolerant reader", () => {
    it("ignores fields a newer producer added to the envelope or a payload", () => {
      const original = wire.get("incident.status.changed")
      const newer = {
        ...(original as object),
        addedByV1Point1: true,
        payload: {
          ...(original as { payload: object }).payload,
          reason: "added later",
        },
      }

      expect(parseDomainEvent(JSON.stringify(newer))?.type).toBe(
        "incident.status.changed"
      )
    })

    it("refuses an event from a schema version it does not know, instead of guessing", () => {
      const future = {
        ...(wire.get("auth.logout") as object),
        schemaVersion: 2,
      }

      expect(parseDomainEvent(JSON.stringify(future))).toBeNull()
    })

    it.each([undefined, "", "{", "null", "[]", '{"type":"incident.created"}'])(
      "refuses %j without throwing",
      (input) => {
        expect(parseDomainEvent(input)).toBeNull()
      }
    )
  })
})

describe("the realtime contract with the web client", () => {
  const organization = Rooms.organization(
    "00000000-0000-4000-8000-000000000001"
  )
  const incident = Rooms.incident(
    "00000000-0000-4000-8000-000000000001",
    "00000000-0000-4000-8000-000000000003"
  )
  const personal = Rooms.user("00000000-0000-4000-8000-000000000006")

  // event type -> [socket event name, room], or null when nothing is sent.
  const routing: Record<string, [string, string] | null> = {
    "incident.created": [SocketEvents.INCIDENT_CREATED, organization],
    "incident.updated": [SocketEvents.INCIDENT_UPDATED, incident],
    "incident.status.changed": [SocketEvents.INCIDENT_STATUS_CHANGED, incident],
    "incident.severity.changed": [
      SocketEvents.INCIDENT_SEVERITY_CHANGED,
      incident,
    ],
    "incident.resolved": [SocketEvents.INCIDENT_RESOLVED, incident],
    "incident.assignment.created": [
      SocketEvents.INCIDENT_ASSIGNMENT_CREATED,
      incident,
    ],
    "incident.assignment.removed": [
      SocketEvents.INCIDENT_ASSIGNMENT_REMOVED,
      incident,
    ],
    "incident.comment.created": [
      SocketEvents.INCIDENT_COMMENT_CREATED,
      incident,
    ],
    "incident.comment.updated": [
      SocketEvents.INCIDENT_COMMENT_UPDATED,
      incident,
    ],
    "incident.comment.deleted": [
      SocketEvents.INCIDENT_COMMENT_DELETED,
      incident,
    ],
    "incident.activity.created": [
      SocketEvents.INCIDENT_ACTIVITY_CREATED,
      incident,
    ],
    "member.invited": [SocketEvents.MEMBER_INVITED, organization],
    "notification.created": [SocketEvents.NOTIFICATION_CREATED, personal],
    "member.role.changed": null,
    "member.removed": null,
    "service.created": null,
    "service.updated": null,
    "service.deleted": null,
    "organization.updated": null,
    "organization.registered": null,
    "auth.login.succeeded": null,
    "auth.logout": null,
  }

  // These also tell the organization which incident changed.
  const announced = [
    "incident.updated",
    "incident.resolved",
    "incident.assignment.created",
    "incident.assignment.removed",
  ]

  it("lists every event type", () => {
    expect(Object.keys(routing).sort()).toEqual([...contractTypes].sort())
  })

  it.each(Object.entries(routing))("%s -> %j", (type, expected) => {
    const actions = routeToSockets(event(type))

    if (expected === null) {
      expect(actions.filter((action) => action.kind === "emit")).toEqual([])
      return
    }
    expect(
      actions.map((action) =>
        action.kind === "emit" ? [action.event, action.room] : action.kind
      )
    ).toEqual(
      announced.includes(type)
        ? [expected, [SocketEvents.INCIDENT_CHANGED, organization]]
        : [expected]
    )
  })

  it.each(announced)("%s tells the organization only the id", (type) => {
    const note = routeToSockets(event(type))[1]

    expect(note?.kind === "emit" && note.message.data).toEqual({
      incidentId: "00000000-0000-4000-8000-000000000003",
    })
  })

  it("evicts a removed member by their personal room", () => {
    expect(routeToSockets(event("member.removed"))).toEqual([
      { kind: "disconnect", room: personal },
    ])
  })

  it("names the sender's event id and time on every message, for client de-duplication", () => {
    for (const type of contractTypes) {
      for (const action of routeToSockets(event(type))) {
        if (action.kind !== "emit") continue
        expect(action.message).toMatchObject({
          eventId: (wire.get(type) as { id: string }).id,
          timestamp: "2026-12-01T10:00:00.000Z",
          organizationId: "00000000-0000-4000-8000-000000000001",
        })
      }
    }
  })

  it("never puts an email address in anything sent to a client", () => {
    for (const type of contractTypes) {
      for (const action of routeToSockets(event(type))) {
        if (action.kind === "emit") {
          expect(JSON.stringify(action.message)).not.toMatch(/@\w+\./)
        }
      }
    }
  })
})
