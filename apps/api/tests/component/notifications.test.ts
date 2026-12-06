import { randomUUID } from "node:crypto"
import { beforeAll, describe, expect, it } from "vitest"
import { z } from "zod"
import {
  addMember,
  API,
  componentTestsEnabled,
  createIncident,
  createService,
  db,
  eventually,
  listOf,
  newClient,
  registerTenant,
  type Member,
  type Tenant,
} from "./support/world.js"

const notificationShape = z.object({
  id: z.string(),
  type: z.string(),
  status: z.string(),
  readAt: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
})
type Notification = z.infer<typeof notificationShape>

describe.skipIf(!componentTestsEnabled)("notifications", () => {
  let tenant: Tenant
  let owner: Member
  let admin: Member
  let engineer: Member
  let colleague: Member
  let viewer: Member
  let serviceId: string

  beforeAll(async () => {
    tenant = await registerTenant("notifications")
    owner = tenant.owner
    admin = await addMember(tenant, "ADMIN", "Ada Admin")
    engineer = await addMember(tenant, "ENGINEER", "Eli Engineer")
    colleague = await addMember(tenant, "ENGINEER", "Cy Colleague")
    viewer = await addMember(tenant, "VIEWER", "Vi Viewer")
    // The admin owns the service, so is told about what is opened on it.
    serviceId = await createService(admin, "notified-service")
  })

  async function inboxOf(
    member: Member,
    query = ""
  ): Promise<{ notifications: Notification[]; total: number }> {
    const response = await member.client.get(`${API}/notifications${query}`)
    expect(response.status, response.text).toBe(200)
    const { pagination } = z
      .object({ pagination: z.object({ total: z.number() }) })
      .parse(response.body)
    return {
      notifications: listOf(response).map((item) =>
        notificationShape.parse(item)
      ),
      total: pagination.total,
    }
  }

  const waitForCount = (member: Member, count: number, query = "") =>
    eventually(async () => {
      expect((await inboxOf(member, query)).total).toBe(count)
    })

  describe("who is told", () => {
    let incidentId: string

    beforeAll(async () => {
      incidentId = await createIncident(owner, serviceId, {
        title: "Queue is backing up",
        severity: "CRITICAL",
        assignees: [engineer.id],
      })
      await waitForCount(engineer, 1)
      await waitForCount(admin, 1)
    })

    it("tells an assignee they were assigned, with what they need to open it", async () => {
      const { notifications } = await inboxOf(engineer)

      expect(notifications).toHaveLength(1)
      expect(notifications[0]).toMatchObject({
        type: "ASSIGNMENT",
        status: "UNREAD",
        readAt: null,
        payload: {
          incidentId,
          title: "Queue is backing up",
          severity: "CRITICAL",
          assignedById: owner.id,
        },
      })
    })

    it("tells the service owner that an incident was opened on it", async () => {
      const { notifications } = await inboxOf(admin)

      expect(notifications).toHaveLength(1)
      expect(notifications[0]).toMatchObject({
        type: "INCIDENT_CREATED",
        payload: { incidentId, createdById: owner.id },
      })
    })

    it("does not tell people who were not involved, or the one who acted", async () => {
      // Give anything that was going to arrive a moment to do so.
      await new Promise((resolve) => setTimeout(resolve, 500))

      expect((await inboxOf(owner)).total).toBe(0)
      expect((await inboxOf(viewer)).total).toBe(0)
      expect((await inboxOf(colleague)).total).toBe(0)
    })

    it("tells someone who is assigned later", async () => {
      const response = await owner.client.post(
        `${API}/incidents/${incidentId}/assignments`,
        { memberId: colleague.id }
      )
      expect(response.status, response.text).toBe(201)

      await waitForCount(colleague, 1)
      expect((await inboxOf(colleague)).notifications[0]).toMatchObject({
        type: "ASSIGNMENT",
        payload: { incidentId, assignedById: owner.id },
      })
    })

    it("does not tell someone who assigns themselves", async () => {
      const own = await createIncident(engineer, serviceId, {
        title: "My own",
      })
      const before = (await inboxOf(engineer)).total

      const response = await engineer.client.post(
        `${API}/incidents/${own}/assignments`,
        { memberId: engineer.id }
      )
      expect(response.status, response.text).toBe(201)
      await new Promise((resolve) => setTimeout(resolve, 500))

      expect((await inboxOf(engineer)).total).toBe(before)
    })

    it("does not tell the service owner about an incident they opened themselves", async () => {
      // The assignee's notification comes from the same event, so once it is
      // there the owner's would be too.
      const mine = await createIncident(admin, serviceId, {
        title: "Opened by its owner",
        assignees: [colleague.id],
      })
      const mentioning = (notifications: Notification[]) =>
        notifications.filter(
          (notification) => notification.payload["incidentId"] === mine
        )

      await eventually(async () => {
        expect(
          mentioning((await inboxOf(colleague)).notifications)
        ).toHaveLength(1)
      })

      expect(mentioning((await inboxOf(admin)).notifications)).toHaveLength(0)
    })

    it("delivers each notification once, written in the same step that recorded it", async () => {
      const rows = await db().notification.findMany({
        where: { recipientId: engineer.id, type: "ASSIGNMENT" },
      })
      const events = await db().outboxEvent.findMany({
        where: {
          organizationId: tenant.organizationId,
          type: "notification.created",
        },
      })

      const forThisIncident = rows.filter(
        (row) =>
          typeof row.payload === "object" &&
          row.payload !== null &&
          "incidentId" in row.payload &&
          row.payload.incidentId === incidentId
      )
      expect(forThisIncident).toHaveLength(1)
      expect(events.length).toBeGreaterThanOrEqual(rows.length)
    })
  })

  describe("the inbox", () => {
    let recipient: Member

    beforeAll(async () => {
      recipient = await addMember(tenant, "ENGINEER", "Rae Recipient")
      for (const title of ["One", "Two", "Three"]) {
        await createIncident(owner, serviceId, {
          title,
          assignees: [recipient.id],
        })
      }
      await waitForCount(recipient, 3)
    })

    it("lists the newest first and pages through the rest", async () => {
      const first = await recipient.client.get(`${API}/notifications?limit=2`)
      const second = await recipient.client.get(
        `${API}/notifications?limit=2&page=2`
      )

      expect(first.body).toMatchObject({
        pagination: { page: 1, limit: 2, total: 3, pages: 2 },
      })
      const ids = [...listOf(first), ...listOf(second)].map(
        (item) => notificationShape.parse(item).id
      )
      expect(listOf(first)).toHaveLength(2)
      expect(listOf(second)).toHaveLength(1)
      expect(new Set(ids).size).toBe(3)
      const titles = [...listOf(first), ...listOf(second)].map(
        (item) => notificationShape.parse(item).payload["title"]
      )
      expect(titles).toEqual(["Three", "Two", "One"])
    })

    it("marks one read, once, and keeps when", async () => {
      const [target] = (await inboxOf(recipient)).notifications
      expect(target).toBeDefined()
      const id = target?.id ?? ""

      const read = await recipient.client.patch(`${API}/notifications/${id}`)
      expect(read.status, read.text).toBe(200)
      expect(read.body).toMatchObject({
        data: { id, status: "READ", readAt: expect.any(String) },
      })

      const readAt = notificationShape.parse(
        (read.body as { data: unknown }).data
      ).readAt
      const again = await recipient.client.patch(`${API}/notifications/${id}`, {
        status: "ARCHIVED",
      })
      expect(again.body).toMatchObject({
        data: { status: "ARCHIVED", readAt },
      })
    })

    it("hides archived items unless they are asked for", async () => {
      const everything = (await inboxOf(recipient)).notifications
      const archived = (await inboxOf(recipient, "?status=ARCHIVED"))
        .notifications

      expect(archived).toHaveLength(1)
      expect(everything.map((item) => item.id)).not.toContain(archived[0]?.id)
      expect(everything).toHaveLength(2)
      expect((await inboxOf(recipient, "?status=UNREAD")).total).toBe(2)
    })

    it("marks everything read at once", async () => {
      const response = await recipient.client.post(
        `${API}/notifications/read-all`
      )

      expect(response.body).toMatchObject({ data: { updated: 2 } })
      expect((await inboxOf(recipient, "?status=UNREAD")).total).toBe(0)
      const again = await recipient.client.post(`${API}/notifications/read-all`)
      expect(again.body).toMatchObject({ data: { updated: 0 } })
    })

    it("is private: someone else's notification is not found", async () => {
      const [mine] = (await inboxOf(admin)).notifications
      const id = mine?.id ?? ""

      const response = await recipient.client.patch(
        `${API}/notifications/${id}`
      )

      expect(response.status).toBe(404)
      expect(response.body).toMatchObject({
        error: { code: "NOTIFICATION_NOT_FOUND" },
      })
      expect(
        (await db().notification.findUnique({ where: { id } }))?.status
      ).toBe("UNREAD")
    })

    it("rejects what cannot be a state, and ids that do not exist", async () => {
      const [target] = (await inboxOf(recipient)).notifications
      const unread = await recipient.client.patch(
        `${API}/notifications/${target?.id ?? ""}`,
        { status: "UNREAD" }
      )
      const missing = await recipient.client.patch(
        `${API}/notifications/${randomUUID()}`
      )

      expect(unread.status).toBe(400)
      expect(missing.status).toBe(404)
    })

    it("needs a signed-in caller", async () => {
      const anonymous = newClient()

      expect((await anonymous.get(`${API}/notifications`)).status).toBe(401)
    })
  })

  it("does not tell a member who has left", async () => {
    const leaver = await addMember(tenant, "ENGINEER", "Leah Leaver")
    const before = await db().notification.count({
      where: { recipientId: leaver.id },
    })
    expect(before).toBe(0)

    // Assigned, then removed before the consumer got to it, is the same to
    // the consumer as a recipient who was never there: nothing is created.
    const incident = await createIncident(owner, serviceId, {
      title: "Race with removal",
    })
    const removed = await admin.client.delete(`${API}/members/${leaver.id}`)
    expect(removed.status, removed.text).toBe(204)
    await owner.client.post(`${API}/incidents/${incident}/assignments`, {
      memberId: leaver.id,
    })

    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(
      await db().notification.count({ where: { recipientId: leaver.id } })
    ).toBe(0)
  })
})
