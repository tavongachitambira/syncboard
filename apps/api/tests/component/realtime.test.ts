import { beforeAll, describe, expect, it } from "vitest"
import { SocketEvents } from "@workspace/shared"
import {
  addMember,
  API,
  componentTestsEnabled,
  createIncident,
  createService,
  db,
  idOf,
  registerTenant,
  type Member,
  type Tenant,
} from "./support/world.js"
import { RealtimeClient } from "./support/realtime.js"

// A change made through the API reaches browsers through the outbox, the
// stream and the socket server. Here every one of those is real.
describe.skipIf(!componentTestsEnabled)("realtime delivery", () => {
  let tenant: Tenant
  let other: Tenant
  let owner: Member
  let admin: Member
  let engineer: Member
  let outsider: Member
  let serviceId: string
  let otherServiceId: string

  beforeAll(async () => {
    tenant = await registerTenant("realtime")
    other = await registerTenant("elsewhere")
    owner = tenant.owner
    admin = await addMember(tenant, "ADMIN", "Ada Admin")
    engineer = await addMember(tenant, "ENGINEER", "Eli Engineer")
    outsider = other.owner
    serviceId = await createService(admin, "realtime-service")
    otherServiceId = await createService(outsider, "elsewhere-service")
  })

  // Waits until what was sent before has reached the client, by sending a new
  // incident (which goes to the whole organization) and waiting for that. The
  // pipeline keeps order, so this is how a test shows that something was NOT
  // delivered without guessing at a delay.
  async function settle(
    tenantOf: Tenant,
    serviceOf: string,
    ...clients: RealtimeClient[]
  ): Promise<void> {
    const marker = await createIncident(tenantOf.owner, serviceOf, {
      title: "Marker",
    })
    for (const client of clients) {
      await client.waitFor(
        () =>
          client
            .named(SocketEvents.INCIDENT_CREATED)
            .some((message) => message.resourceId === marker),
        "the marker incident"
      )
    }
  }

  it("refuses a connection that has no session", async () => {
    const message = await RealtimeClient.refused()

    expect(message).toMatch(/token|auth/i)
  })

  it("tells the whole organization about a new incident, and nobody else", async () => {
    const [ownerTab, engineerTab, outsiderTab] = await Promise.all([
      RealtimeClient.connect(owner),
      RealtimeClient.connect(engineer),
      RealtimeClient.connect(outsider),
    ])

    const incident = await createIncident(admin, serviceId, {
      title: "Everybody should hear this",
    })

    for (const tab of [ownerTab, engineerTab]) {
      await tab.waitFor(
        () =>
          tab
            .named(SocketEvents.INCIDENT_CREATED)
            .some((message) => message.resourceId === incident),
        "the new incident"
      )
    }
    const heard = ownerTab
      .named(SocketEvents.INCIDENT_CREATED)
      .find((message) => message.resourceId === incident)
    expect(heard).toMatchObject({
      organizationId: tenant.organizationId,
      resourceId: incident,
      data: { id: incident, title: "Everybody should hear this" },
    })
    // The id of the event that made it happen, for the client to deduplicate on.
    const stored = await db().outboxEvent.findFirst({
      where: { aggregateId: incident, type: "incident.created" },
    })
    expect(heard?.eventId).toBe(stored?.id)

    await settle(other, otherServiceId, outsiderTab)
    expect(
      outsiderTab
        .named(SocketEvents.INCIDENT_CREATED)
        .map((message) => message.resourceId)
    ).not.toContain(incident)
  })

  it("sends an incident's changes to the people following it", async () => {
    const incident = await createIncident(owner, serviceId, {
      title: "Followed",
    })
    const [follower, bystander] = await Promise.all([
      RealtimeClient.connect(engineer),
      RealtimeClient.connect(admin),
    ])
    expect(await follower.follow(incident)).toMatchObject({ success: true })

    const updated = await owner.client.patch(`${API}/incidents/${incident}`, {
      title: "Followed, and renamed",
      version: 1,
    })
    expect(updated.status, updated.text).toBe(200)
    const comment = await owner.client.post(
      `${API}/incidents/${incident}/comments`,
      { content: "Looking into it" }
    )
    expect(comment.status, comment.text).toBe(201)
    const resolved = await owner.client.post(
      `${API}/incidents/${incident}/resolve`
    )
    expect(resolved.status, resolved.text).toBe(200)

    await follower.waitFor(
      () =>
        follower
          .named(SocketEvents.INCIDENT_RESOLVED)
          .some((message) => message.resourceId === incident),
      "the resolution"
    )
    expect(
      follower.named(SocketEvents.INCIDENT_UPDATED).map((m) => m.resourceId)
    ).toContain(incident)
    expect(
      follower
        .named(SocketEvents.INCIDENT_COMMENT_CREATED)
        .map((message) => message.resourceId)
    ).toContain(incident)
    expect(idOf(comment)).toEqual(expect.any(String))

    // A colleague who does not follow it hears none of this.
    await settle(tenant, serviceId, bystander)
    for (const event of [
      SocketEvents.INCIDENT_UPDATED,
      SocketEvents.INCIDENT_COMMENT_CREATED,
      SocketEvents.INCIDENT_RESOLVED,
      SocketEvents.INCIDENT_STATUS_CHANGED,
    ]) {
      expect(bystander.named(event), event).toEqual([])
    }
  })

  it("stops sending once someone stops following", async () => {
    const incident = await createIncident(owner, serviceId, {
      title: "Followed, then not",
    })
    const tab = await RealtimeClient.connect(engineer)
    await tab.follow(incident)
    await owner.client.patch(`${API}/incidents/${incident}`, {
      title: "First change",
      version: 1,
    })
    await tab.waitFor(
      () => tab.named(SocketEvents.INCIDENT_UPDATED).length === 1,
      "the first change"
    )

    expect(
      await tab.socket
        .timeout(3_000)
        .emitWithAck(SocketEvents.INCIDENT_LEAVE, { incidentId: incident })
    ).toMatchObject({ success: true })
    await owner.client.patch(`${API}/incidents/${incident}`, {
      title: "Second change",
      version: 2,
    })
    await settle(tenant, serviceId, tab)

    expect(tab.named(SocketEvents.INCIDENT_UPDATED)).toHaveLength(1)
  })

  it("does not let another organization follow this one's incidents", async () => {
    const incident = await createIncident(owner, serviceId, {
      title: "Not for outsiders",
    })
    const snoop = await RealtimeClient.connect(outsider)

    // The id is accepted, but the room it names is one of the snoop's own
    // organization's: nothing of ours is ever sent there.
    await snoop.follow(incident)
    await owner.client.patch(`${API}/incidents/${incident}`, {
      title: "Still not for outsiders",
      version: 1,
    })
    await owner.client.post(`${API}/incidents/${incident}/comments`, {
      content: "Private",
    })
    await settle(other, otherServiceId, snoop)

    expect(snoop.named(SocketEvents.INCIDENT_UPDATED)).toEqual([])
    expect(snoop.named(SocketEvents.INCIDENT_COMMENT_CREATED)).toEqual([])
    expect(
      snoop
        .named(SocketEvents.INCIDENT_CREATED)
        .map((message) => message.organizationId)
    ).not.toContain(tenant.organizationId)
  })

  it("pushes a notification to the person it is for, and to no one else", async () => {
    const incident = await createIncident(owner, serviceId, {
      title: "Needs an engineer",
    })
    const [recipient, bystander] = await Promise.all([
      RealtimeClient.connect(engineer),
      RealtimeClient.connect(admin),
    ])

    const assigned = await owner.client.post(
      `${API}/incidents/${incident}/assignments`,
      { memberId: engineer.id }
    )
    expect(assigned.status, assigned.text).toBe(201)

    await recipient.waitFor(
      () =>
        recipient
          .named(SocketEvents.NOTIFICATION_CREATED)
          .some(
            (message) =>
              typeof message.data === "object" &&
              message.data !== null &&
              JSON.stringify(message.data).includes(incident)
          ),
      "the notification"
    )
    await settle(tenant, serviceId, bystander)
    expect(
      bystander
        .named(SocketEvents.NOTIFICATION_CREATED)
        .filter((message) => JSON.stringify(message.data).includes(incident))
    ).toEqual([])
  })

  it("disconnects a member who is removed from the organization", async () => {
    const leaver = await addMember(tenant, "VIEWER", "Leah Leaver")
    const tab = await RealtimeClient.connect(leaver)
    const closed = tab.disconnected()

    const removed = await admin.client.delete(`${API}/members/${leaver.id}`)
    expect(removed.status, removed.text).toBe(204)

    expect(await closed).toBe("io server disconnect")
  })
})
