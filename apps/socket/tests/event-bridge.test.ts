import { InMemoryBroker } from "@workspace/chassis"
import {
  EVENT_DEAD_LETTER_STREAM,
  EVENT_STREAM,
  Rooms,
  SocketEvents,
  type DomainEvent,
} from "@workspace/shared"
import {
  buildEvent,
  incidentSnapshot,
  notificationSnapshot,
  person,
  uuid,
} from "@workspace/shared/testing"
import pino from "pino"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { EventBridge } from "../src/bridge/event-bridge.js"
import type { RoomGateway } from "../src/bridge/gateway.js"
import { RecordingMetrics } from "./support/harness.js"

type Emitted = { room: string; event: string; message: unknown }

class RecordingGateway implements RoomGateway {
  readonly emitted: Emitted[] = []
  readonly disconnected: string[] = []
  // Rooms for which emit throws, to exercise the failure path.
  failFor = new Set<string>()

  emit(room: string, event: string, message: unknown): void {
    if (this.failFor.has(room)) throw new Error(`cannot emit to ${room}`)
    this.emitted.push({ room, event, message })
  }

  disconnect(room: string): void {
    this.disconnected.push(room)
  }
}

describe("event bridge", () => {
  let broker: InMemoryBroker
  let gateway: RecordingGateway
  let metrics: RecordingMetrics
  let bridge: EventBridge

  const publish = (event: DomainEvent): Promise<string> =>
    broker.publish(EVENT_STREAM, {
      event: JSON.stringify(event),
      type: event.type,
    })

  beforeEach(async () => {
    broker = new InMemoryBroker()
    gateway = new RecordingGateway()
    metrics = new RecordingMetrics()
    bridge = new EventBridge({
      broker,
      gateway,
      metrics,
      logger: pino({ level: "silent" }),
      instanceId: "test",
    })
    await bridge.start()
  })

  afterEach(async () => {
    await bridge.stop()
    await broker.close()
  })

  it("pushes a new incident to its organization room", async () => {
    const incident = incidentSnapshot()
    const event = buildEvent(
      "incident.created",
      { incident, serviceOwnerId: uuid() },
      { organizationId: incident.organizationId, aggregateId: incident.id }
    )

    await publish(event)
    await broker.idle()

    expect(gateway.emitted).toEqual([
      {
        room: Rooms.organization(incident.organizationId),
        event: SocketEvents.INCIDENT_CREATED,
        message: {
          eventId: event.id,
          timestamp: event.occurredAt,
          organizationId: incident.organizationId,
          resourceId: incident.id,
          data: incident,
        },
      },
    ])
    expect(metrics.total("socket_bridge_events_total")).toBe(1)
    expect(
      metrics.total("socket_bridge_actions_total", { action: "emit" })
    ).toBe(1)
  })

  it("scopes incident events to the room of the event's organization", async () => {
    const organizationId = uuid()
    const incidentId = uuid()

    await publish(
      buildEvent(
        "incident.status.changed",
        { incidentId, from: "OPEN", to: "INVESTIGATING", version: 2 },
        { organizationId, aggregateId: incidentId }
      )
    )
    await broker.idle()

    expect(gateway.emitted.map((entry) => entry.room)).toEqual([
      Rooms.incident(organizationId, incidentId),
    ])
    // Not the bare incident id: that name would be shared by organizations.
    expect(gateway.emitted[0]?.room).toContain(organizationId)
  })

  it("tells the organization which incident changed, after its own room", async () => {
    const organizationId = uuid()
    const incidentId = uuid()
    const event = buildEvent(
      "incident.assignment.removed",
      { incidentId, assignee: person() },
      { organizationId, aggregateId: incidentId }
    )

    await publish(event)
    await broker.idle()

    expect(gateway.emitted.map((entry) => entry.room)).toEqual([
      Rooms.incident(organizationId, incidentId),
      Rooms.organization(organizationId),
    ])
    expect(gateway.emitted[1]).toEqual({
      room: Rooms.organization(organizationId),
      event: SocketEvents.INCIDENT_CHANGED,
      message: {
        eventId: event.id,
        timestamp: event.occurredAt,
        organizationId,
        resourceId: incidentId,
        data: { incidentId },
      },
    })
  })

  it("addresses a notification to its recipient only", async () => {
    const recipientId = uuid()
    const notification = notificationSnapshot()

    await publish(
      buildEvent(
        "notification.created",
        { recipientId, notification },
        { aggregateId: recipientId }
      )
    )
    await broker.idle()

    expect(gateway.emitted).toHaveLength(1)
    expect(gateway.emitted[0]).toMatchObject({
      room: Rooms.user(recipientId),
      event: SocketEvents.NOTIFICATION_CREATED,
      message: { resourceId: notification.id, data: notification },
    })
  })

  it("evicts a removed member instead of emitting anything", async () => {
    const memberId = uuid()

    await publish(
      buildEvent("member.removed", { memberId }, { aggregateId: memberId })
    )
    await broker.idle()

    expect(gateway.disconnected).toEqual([Rooms.user(memberId)])
    expect(gateway.emitted).toEqual([])
    expect(
      metrics.total("socket_bridge_actions_total", { action: "disconnect" })
    ).toBe(1)
  })

  it("counts events that have no socket message and sends nothing", async () => {
    await publish(
      buildEvent("organization.registered", {
        organizationId: uuid(),
        ownerId: uuid(),
      })
    )
    await broker.idle()

    expect(gateway.emitted).toEqual([])
    expect(gateway.disconnected).toEqual([])
    expect(
      metrics.total("socket_bridge_events_total", {
        type: "organization.registered",
      })
    ).toBe(1)
  })

  describe("input it cannot use", () => {
    const unusable: [string, Record<string, string>][] = [
      ["no event field", { type: "incident.created" }],
      ["text that is not JSON", { event: "{not json" }],
      ["JSON that is not an event", { event: JSON.stringify({ hello: 1 }) }],
      [
        "an event from a newer producer",
        {
          event: JSON.stringify({
            ...buildEvent("auth.logout", { userId: uuid() }),
            schemaVersion: 2,
          }),
        },
      ],
    ]

    it.each(unusable)(
      "skips %s without failing, retrying or dead-lettering it",
      async (_name, fields) => {
        await broker.publish(EVENT_STREAM, fields)
        await broker.idle()

        expect(gateway.emitted).toEqual([])
        expect(
          metrics.total("socket_bridge_skipped_total", { reason: "unreadable" })
        ).toBe(1)
        expect(metrics.total("socket_bridge_errors_total")).toBe(0)
        expect(await broker.length(EVENT_DEAD_LETTER_STREAM)).toBe(0)
      }
    )

    it("keeps delivering after one", async () => {
      const incident = incidentSnapshot()

      await broker.publish(EVENT_STREAM, { event: "garbage" })
      await publish(
        buildEvent(
          "incident.created",
          { incident, serviceOwnerId: uuid() },
          { organizationId: incident.organizationId }
        )
      )
      await broker.idle()

      expect(gateway.emitted).toHaveLength(1)
    })
  })

  describe("when pushing fails", () => {
    it("retries, parks the message in the dead-letter stream and moves on", async () => {
      const broken = incidentSnapshot()
      const fine = incidentSnapshot()
      gateway.failFor.add(Rooms.organization(broken.organizationId))

      await publish(
        buildEvent(
          "incident.created",
          { incident: broken, serviceOwnerId: uuid() },
          { organizationId: broken.organizationId }
        )
      )
      await publish(
        buildEvent(
          "incident.created",
          { incident: fine, serviceOwnerId: uuid() },
          { organizationId: fine.organizationId }
        )
      )
      await broker.idle()

      expect(metrics.total("socket_bridge_errors_total")).toBeGreaterThan(1)
      const parked = broker.entries(EVENT_DEAD_LETTER_STREAM)
      expect(parked).toHaveLength(1)
      expect(parked[0]?.fields["group"]).toBe("socket-gateway")
      // The healthy event behind it was not held up.
      expect(gateway.emitted.map((entry) => entry.room)).toEqual([
        Rooms.organization(fine.organizationId),
      ])
    })
  })

  describe("lifecycle", () => {
    it("starts from the present: earlier events are not replayed", async () => {
      const late = new InMemoryBroker()
      const lateGateway = new RecordingGateway()
      const incident = incidentSnapshot()
      await late.publish(EVENT_STREAM, {
        event: JSON.stringify(
          buildEvent(
            "incident.created",
            { incident, serviceOwnerId: uuid() },
            { organizationId: incident.organizationId }
          )
        ),
      })

      const lateBridge = new EventBridge({
        broker: late,
        gateway: lateGateway,
        metrics: new RecordingMetrics(),
        logger: pino({ level: "silent" }),
        instanceId: "late",
      })
      await lateBridge.start()
      await late.idle()
      await lateBridge.stop()

      expect(lateGateway.emitted).toEqual([])
    })

    it("stops delivering once stopped", async () => {
      expect(bridge.running).toBe(true)
      await bridge.stop()
      expect(bridge.running).toBe(false)

      const incident = incidentSnapshot()
      await publish(
        buildEvent(
          "incident.created",
          { incident, serviceOwnerId: uuid() },
          { organizationId: incident.organizationId }
        )
      )
      await broker.idle()

      expect(gateway.emitted).toEqual([])
    })
  })
})
