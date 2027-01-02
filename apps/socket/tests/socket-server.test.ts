import {
  ErrorCode,
  Rooms,
  SocketEvents,
  type SocketAck,
} from "@workspace/shared"
import {
  buildEvent,
  incidentSnapshot,
  notificationSnapshot,
  person,
  uuid,
} from "@workspace/shared/testing"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { MAX_INCIDENT_ROOMS } from "../src/handlers/rooms.js"
import { startHarness, WEB_URL, type Harness } from "./support/harness.js"
import {
  claimsOf,
  createKeys,
  signToken,
  signWithSecret,
  user,
} from "./support/tokens.js"

const { INCIDENT_JOIN, INCIDENT_LEAVE } = SocketEvents
const ok: SocketAck = { success: true }
// Same shape as a REST error body; the message is wording, not contract.
const invalid = {
  success: false,
  error: { code: ErrorCode.VALIDATION_ERROR, message: expect.any(String) },
}

describe("socket server", () => {
  let h: Harness

  beforeAll(async () => {
    h = await startHarness()
  })
  afterAll(async () => {
    await h.stop()
  })

  describe("handshake", () => {
    it("accepts a valid access token from the web origin", async () => {
      const client = await h.connect(user(), {
        headers: { origin: WEB_URL },
      })

      expect(client.socket.connected).toBe(true)
    })

    it("accepts a client that sends no Origin header (not a browser)", async () => {
      const client = await h.connect(user())

      expect(client.socket.connected).toBe(true)
    })

    it("refuses a browser page from another origin", async () => {
      const token = await signToken(h.keys, user())

      const refusal = await h.attempt({
        cookie: h.cookieFor(token),
        headers: { origin: "https://evil.example" },
      })

      // Refused at the HTTP upgrade, before authentication ran.
      expect(refusal.code).toBeUndefined()
    })

    it("refuses a request without a cookie: MISSING_TOKEN", async () => {
      expect(await h.attempt()).toMatchObject({
        code: ErrorCode.MISSING_TOKEN,
      })
    })

    it("refuses an empty token: MISSING_TOKEN", async () => {
      expect(await h.attempt({ cookie: h.cookieFor("") })).toMatchObject({
        code: ErrorCode.MISSING_TOKEN,
      })
    })

    it("refuses an expired token: TOKEN_EXPIRED", async () => {
      const token = await signToken(h.keys, user(), -60)

      expect(await h.attempt({ cookie: h.cookieFor(token) })).toMatchObject({
        code: ErrorCode.TOKEN_EXPIRED,
      })
    })

    it("refuses a token that is not a JWT: INVALID_TOKEN", async () => {
      expect(
        await h.attempt({ cookie: h.cookieFor("not.a.jwt") })
      ).toMatchObject({ code: ErrorCode.INVALID_TOKEN })
    })

    it("refuses a token signed with another key: INVALID_TOKEN", async () => {
      const stranger = await createKeys()
      const token = await signToken(stranger, user())

      expect(await h.attempt({ cookie: h.cookieFor(token) })).toMatchObject({
        code: ErrorCode.INVALID_TOKEN,
      })
    })

    it("refuses a token whose header names another algorithm: INVALID_TOKEN", async () => {
      // Forged with a secret and HS256; the server only accepts RS256.
      const token = await signWithSecret(user(), h.keys.publicPem)

      expect(await h.attempt({ cookie: h.cookieFor(token) })).toMatchObject({
        code: ErrorCode.INVALID_TOKEN,
      })
    })

    it("refuses a validly signed token missing the organization claim: INVALID_TOKEN", async () => {
      const who = user()
      const withoutOrganization = Object.fromEntries(
        Object.entries(claimsOf(who)).filter(
          ([name]) => name !== "organizationId"
        )
      )
      const token = await signToken(h.keys, who, 900, withoutOrganization)

      expect(await h.attempt({ cookie: h.cookieFor(token) })).toMatchObject({
        code: ErrorCode.INVALID_TOKEN,
      })
    })
  })

  describe("organization room", () => {
    it("delivers a new incident to every member of that organization only", async () => {
      const organizationId = uuid()
      const first = await h.connect(user({ organizationId }))
      const second = await h.connect(user({ organizationId }))
      const outsider = await h.connect(user())
      const incident = incidentSnapshot({ organizationId })

      await h.publish(
        buildEvent(
          "incident.created",
          { incident, serviceOwnerId: uuid() },
          { organizationId, aggregateId: incident.id }
        )
      )
      await h.settle(organizationId, first, second)
      await h.settle(outsider.who.organizationId, outsider)

      for (const member of [first, second]) {
        expect(member.named(SocketEvents.INCIDENT_CREATED)).toContainEqual({
          eventId: expect.any(String),
          timestamp: expect.any(String),
          organizationId,
          resourceId: incident.id,
          data: incident,
        })
      }
      expect(
        outsider
          .named(SocketEvents.INCIDENT_CREATED)
          .some(
            (message) =>
              typeof message === "object" &&
              message !== null &&
              "resourceId" in message &&
              message.resourceId === incident.id
          )
      ).toBe(false)
    })

    it("tells members not following an incident only that it changed", async () => {
      const organizationId = uuid()
      const member = await h.connect(user({ organizationId }))
      const following = await h.connect(user({ organizationId }))
      const outsider = await h.connect(user())
      const incident = incidentSnapshot({ organizationId, title: "Private" })
      await following.ack(INCIDENT_JOIN, { incidentId: incident.id })

      const event = buildEvent(
        "incident.updated",
        { incident, changes: ["title"] },
        { organizationId, aggregateId: incident.id }
      )
      await h.publish(event)
      await h.settle(organizationId, member, following)
      await h.settle(outsider.who.organizationId, outsider)

      const note = {
        eventId: event.id,
        timestamp: event.occurredAt,
        organizationId,
        resourceId: incident.id,
        data: { incidentId: incident.id },
      }
      expect(member.named(SocketEvents.INCIDENT_CHANGED)).toEqual([note])
      expect(member.named(SocketEvents.INCIDENT_UPDATED)).toEqual([])
      expect(JSON.stringify(member.received)).not.toContain("Private")
      // In both rooms: one of each.
      expect(following.named(SocketEvents.INCIDENT_CHANGED)).toEqual([note])
      expect(following.named(SocketEvents.INCIDENT_UPDATED)).toHaveLength(1)
      expect(outsider.named(SocketEvents.INCIDENT_CHANGED)).toEqual([])
    })

    it("announces an invitation without any email address", async () => {
      const organizationId = uuid()
      const member = await h.connect(user({ organizationId }))
      const invitationId = uuid()

      await h.publish(
        buildEvent(
          "member.invited",
          { invitationId, role: "ENGINEER" },
          { organizationId, aggregateId: organizationId }
        )
      )
      await h.settle(organizationId, member)

      const [message] = member.named(SocketEvents.MEMBER_INVITED)
      expect(message).toMatchObject({
        resourceId: invitationId,
        data: { invitationId, role: "ENGINEER" },
      })
      expect(JSON.stringify(message)).not.toContain("@")
    })
  })

  describe("incident rooms", () => {
    it("delivers incident events only to sockets that joined that incident", async () => {
      const organizationId = uuid()
      const following = await h.connect(user({ organizationId }))
      const notFollowing = await h.connect(user({ organizationId }))
      const incidentId = uuid()
      expect(await following.ack(INCIDENT_JOIN, { incidentId })).toEqual(ok)

      const event = buildEvent(
        "incident.status.changed",
        { incidentId, from: "OPEN", to: "INVESTIGATING", version: 2 },
        { organizationId, aggregateId: incidentId }
      )
      await h.publish(event)
      await h.settle(organizationId, following, notFollowing)

      expect(following.named(SocketEvents.INCIDENT_STATUS_CHANGED)).toEqual([
        {
          eventId: event.id,
          timestamp: event.occurredAt,
          organizationId,
          resourceId: incidentId,
          data: event.payload,
        },
      ])
      expect(notFollowing.named(SocketEvents.INCIDENT_STATUS_CHANGED)).toEqual(
        []
      )
    })

    it("does not deliver another incident's events", async () => {
      const organizationId = uuid()
      const client = await h.connect(user({ organizationId }))
      const followed = uuid()
      const other = uuid()
      await client.ack(INCIDENT_JOIN, { incidentId: followed })

      await h.publish(
        buildEvent(
          "incident.comment.deleted",
          { incidentId: other, commentId: uuid() },
          { organizationId, aggregateId: other }
        )
      )
      await h.settle(organizationId, client)

      expect(client.named(SocketEvents.INCIDENT_COMMENT_DELETED)).toEqual([])
    })

    it("never crosses organizations, even for the same incident id", async () => {
      const incidentId = uuid()
      const ours = user()
      const theirs = user()
      const us = await h.connect(ours)
      const them = await h.connect(theirs)
      // Both ask for the same incident id: they get different rooms.
      expect(await us.ack(INCIDENT_JOIN, { incidentId })).toEqual(ok)
      expect(await them.ack(INCIDENT_JOIN, { incidentId })).toEqual(ok)

      await h.publish(
        buildEvent(
          "incident.comment.created",
          {
            comment: {
              id: uuid(),
              incidentId,
              author: person(),
              content: "confidential",
              createdAt: new Date().toISOString(),
            },
          },
          { organizationId: ours.organizationId, aggregateId: incidentId }
        )
      )
      await h.settle(ours.organizationId, us)
      await h.settle(theirs.organizationId, them)

      expect(us.named(SocketEvents.INCIDENT_COMMENT_CREATED)).toHaveLength(1)
      expect(them.named(SocketEvents.INCIDENT_COMMENT_CREATED)).toEqual([])
      expect(JSON.stringify(them.received)).not.toContain("confidential")
    })

    it("stops delivering after incident.leave", async () => {
      const organizationId = uuid()
      const client = await h.connect(user({ organizationId }))
      const incidentId = uuid()
      await client.ack(INCIDENT_JOIN, { incidentId })
      expect(await client.ack(INCIDENT_LEAVE, { incidentId })).toEqual(ok)

      await h.publish(
        buildEvent(
          "incident.severity.changed",
          { incidentId, from: "LOW", to: "HIGH", version: 3 },
          { organizationId, aggregateId: incidentId }
        )
      )
      await h.settle(organizationId, client)

      expect(client.named(SocketEvents.INCIDENT_SEVERITY_CHANGED)).toEqual([])
    })

    it("joining twice is harmless: one delivery, not two", async () => {
      const organizationId = uuid()
      const client = await h.connect(user({ organizationId }))
      const incidentId = uuid()
      await client.ack(INCIDENT_JOIN, { incidentId })
      expect(await client.ack(INCIDENT_JOIN, { incidentId })).toEqual(ok)

      await h.publish(
        buildEvent(
          "incident.severity.changed",
          { incidentId, from: "LOW", to: "HIGH", version: 3 },
          { organizationId, aggregateId: incidentId }
        )
      )
      await h.settle(organizationId, client)

      expect(client.named(SocketEvents.INCIDENT_SEVERITY_CHANGED)).toHaveLength(
        1
      )
    })

    it("joins even when the client sends no acknowledgement callback", async () => {
      const organizationId = uuid()
      const client = await h.connect(user({ organizationId }))
      const incidentId = uuid()

      client.socket.emit(INCIDENT_JOIN, { incidentId })
      // Events from one socket are handled in order: once this reply is back,
      // the join above has been handled.
      await client.ack(INCIDENT_JOIN, { incidentId: uuid() })
      await h.publish(
        buildEvent(
          "incident.severity.changed",
          { incidentId, from: "LOW", to: "HIGH", version: 3 },
          { organizationId, aggregateId: incidentId }
        )
      )
      await h.settle(organizationId, client)

      expect(client.named(SocketEvents.INCIDENT_SEVERITY_CHANGED)).toHaveLength(
        1
      )
    })

    it.each([
      ["no payload", undefined],
      ["null", null],
      ["an empty object", {}],
      ["an id that is not a UUID", { incidentId: "not-a-uuid" }],
      ["a number as id", { incidentId: 42 }],
      ["a bare string", "text"],
      ["an array", [uuid()]],
    ])("rejects %s with VALIDATION_ERROR", async (_name, payload) => {
      const client = await h.connect(user())

      expect(await client.ack(INCIDENT_JOIN, payload)).toEqual(invalid)
      expect(await client.ack(INCIDENT_LEAVE, payload)).toEqual(invalid)
    })

    it(`lets one connection follow at most ${MAX_INCIDENT_ROOMS} incidents`, async () => {
      const client = await h.connect(user())
      const first = uuid()
      const ids = [
        first,
        ...Array.from({ length: MAX_INCIDENT_ROOMS - 1 }, uuid),
      ]
      for (const incidentId of ids) {
        expect(await client.ack(INCIDENT_JOIN, { incidentId })).toEqual(ok)
      }

      // One too many.
      expect(await client.ack(INCIDENT_JOIN, { incidentId: uuid() })).toEqual({
        success: false,
        error: { code: ErrorCode.RATE_LIMITED, message: expect.any(String) },
      })
      // Already followed: not a new room, so still fine at the limit.
      expect(await client.ack(INCIDENT_JOIN, { incidentId: first })).toEqual(ok)
      // Leaving frees a place.
      await client.ack(INCIDENT_LEAVE, { incidentId: first })
      expect(await client.ack(INCIDENT_JOIN, { incidentId: uuid() })).toEqual(
        ok
      )
    })
  })

  describe("notifications", () => {
    it("reach the recipient on every device and nobody else in the organization", async () => {
      const organizationId = uuid()
      const recipient = user({ organizationId })
      const phone = await h.connect(recipient)
      const laptop = await h.connect(recipient)
      const colleague = await h.connect(user({ organizationId }))
      const notification = notificationSnapshot()

      await h.publish(
        buildEvent(
          "notification.created",
          { recipientId: recipient.sub, notification },
          { organizationId, aggregateId: recipient.sub }
        )
      )
      await h.settle(organizationId, phone, laptop, colleague)

      for (const device of [phone, laptop]) {
        expect(device.named(SocketEvents.NOTIFICATION_CREATED)).toMatchObject([
          { resourceId: notification.id, data: notification },
        ])
      }
      expect(colleague.named(SocketEvents.NOTIFICATION_CREATED)).toEqual([])
    })
  })

  describe("removing a member", () => {
    it("disconnects every connection of that member and nobody else's", async () => {
      const organizationId = uuid()
      const removed = user({ organizationId })
      const onPhone = await h.connect(removed)
      const onLaptop = await h.connect(removed)
      const colleague = await h.connect(user({ organizationId }))
      const gone = Promise.all([
        onPhone.disconnected(),
        onLaptop.disconnected(),
      ])

      await h.publish(
        buildEvent(
          "member.removed",
          { memberId: removed.sub },
          { organizationId, aggregateId: removed.sub }
        )
      )

      expect(await gone).toEqual([
        "io server disconnect",
        "io server disconnect",
      ])
      await h.settle(organizationId, colleague)
      expect(colleague.socket.connected).toBe(true)
    })

    it("can connect again only with a token, which the API no longer issues", async () => {
      // The socket server holds no membership list: after the eviction a client
      // holding a still-valid access token could reconnect until it expires.
      // That bound is the token lifetime (ADR-02), and this test pins it so a
      // change to it is a conscious one.
      const removed = user()
      const token = await signToken(h.keys, removed)
      const first = await h.connect(removed, { token })
      const gone = first.disconnected()

      await h.publish(
        buildEvent(
          "member.removed",
          { memberId: removed.sub },
          { organizationId: removed.organizationId, aggregateId: removed.sub }
        )
      )
      await gone

      const again = await h.connect(removed, { token })
      expect(again.socket.connected).toBe(true)
    })
  })

  describe("token expiry", () => {
    it("tells the client and closes the connection when the token runs out", async () => {
      const client = await h.connect(user(), { expiresInSeconds: 2 })

      const reason = await client.disconnected(5_000)

      expect(reason).toBe("io server disconnect")
      expect(client.named(SocketEvents.AUTH_EXPIRED)).toHaveLength(1)
    }, 10_000)
  })

  describe("base rooms", () => {
    it("puts each connection in its own organization and user rooms", async () => {
      const who = user()
      await h.connect(who)

      // Looked at through the server, not through events.
      const rooms = h.rooms()
      expect(rooms.get(Rooms.organization(who.organizationId))?.size).toBe(1)
      expect(rooms.get(Rooms.user(who.sub))?.size).toBe(1)
    })
  })
})
