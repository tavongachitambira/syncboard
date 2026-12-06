import { randomUUID } from "node:crypto"
import { beforeAll, describe, expect, it } from "vitest"
import { z } from "zod"
import { ConsumerGroup } from "@workspace/shared"
import {
  addMember,
  API,
  componentTestsEnabled,
  createIncident,
  createService,
  db,
  eventually,
  idOf,
  listOf,
  redis,
  registerTenant,
  type Member,
  type Tenant,
} from "./support/world.js"

const namedShape = z.object({ name: z.string() })
const memberShape = z.object({ id: z.string(), role: z.string() })
const cachedOrganizationShape = z.object({
  v: z.object({ name: z.string() }),
})

const namesOf = (list: unknown[]): string[] =>
  list.map((item) => namedShape.parse(item).name)

describe.skipIf(!componentTestsEnabled)(
  "services, members and the organization",
  () => {
    let tenant: Tenant
    let owner: Member
    let admin: Member
    let engineer: Member
    let viewer: Member

    const servicesKey = (): string =>
      `cache:services:services:${tenant.organizationId}`
    const membersKey = (): string =>
      `cache:members:members:${tenant.organizationId}`
    const organizationKey = (): string =>
      `cache:organizations:organization:${tenant.organizationId}`

    beforeAll(async () => {
      tenant = await registerTenant("catalogue")
      owner = tenant.owner
      admin = await addMember(tenant, "ADMIN", "Ada Admin")
      engineer = await addMember(tenant, "ENGINEER", "Eli Engineer")
      viewer = await addMember(tenant, "VIEWER", "Vi Viewer")
    })

    describe("services", () => {
      it("are created, listed, renamed and deleted by an admin", async () => {
        const name = `svc-${randomUUID().slice(0, 8)}`

        const created = await admin.client.post(`${API}/services`, {
          name,
          description: "Handles things",
        })
        expect(created.status, created.text).toBe(201)
        expect(created.body).toMatchObject({
          data: {
            name,
            description: "Handles things",
            organizationId: tenant.organizationId,
            ownerId: admin.id,
          },
        })
        const id = idOf(created)

        const renamed = await admin.client.patch(`${API}/services/${id}`, {
          name: `${name}-v2`,
        })
        expect(renamed.status, renamed.text).toBe(200)
        expect(
          namesOf(listOf(await viewer.client.get(`${API}/services`)))
        ).toContain(`${name}-v2`)

        const removed = await admin.client.delete(`${API}/services/${id}`)
        expect(removed.status).toBe(204)
        expect(
          namesOf(listOf(await viewer.client.get(`${API}/services`)))
        ).not.toContain(`${name}-v2`)
      })

      it("are changed by admins only, and read by everyone", async () => {
        const name = `svc-${randomUUID().slice(0, 8)}`

        for (const member of [engineer, viewer]) {
          const response = await member.client.post(`${API}/services`, { name })
          expect(response.status).toBe(403)
          expect((await member.client.get(`${API}/services`)).status).toBe(200)
        }
        expect(await db().service.count({ where: { name } })).toBe(0)
      })

      it("refuse a name that is taken, when creating and when renaming", async () => {
        const taken = `svc-${randomUUID().slice(0, 8)}`
        await createService(admin, taken)
        const other = await createService(admin)

        const duplicate = await admin.client.post(`${API}/services`, {
          name: taken,
        })
        const rename = await admin.client.patch(`${API}/services/${other}`, {
          name: taken,
        })

        for (const response of [duplicate, rename]) {
          expect(response.status).toBe(409)
          expect(response.body).toMatchObject({
            error: { code: "SERVICE_NAME_TAKEN" },
          })
        }
      })

      it("reject input that does not validate", async () => {
        const empty = await admin.client.post(`${API}/services`, { name: " " })
        const nothing = await admin.client.patch(
          `${API}/services/${randomUUID()}`,
          {}
        )

        expect(empty.status).toBe(400)
        expect(nothing.status).toBe(400)
      })

      it("are not found when the id is not one of the organization's", async () => {
        const response = await admin.client.patch(
          `${API}/services/${randomUUID()}`,
          { name: "nope" }
        )

        expect(response.status).toBe(404)
        expect(response.body).toMatchObject({
          error: { code: "SERVICE_NOT_FOUND" },
        })
      })

      it("cannot be deleted while they have incidents", async () => {
        const id = await createService(admin)
        await createIncident(admin, id)

        const response = await admin.client.delete(`${API}/services/${id}`)

        expect(response.status).toBe(409)
        expect(await db().service.count({ where: { id } })).toBe(1)
      })

      it("are read from the cache until a write drops it", async () => {
        const id = await createService(
          admin,
          `cached-${randomUUID().slice(0, 6)}`
        )
        const before = namesOf(
          listOf(await viewer.client.get(`${API}/services`))
        )
        expect(await redis().exists(servicesKey())).toBe(1)

        // Behind the API's back, so only a cache can still show the old name.
        await db().service.update({
          where: { id },
          data: { name: "changed-behind-the-api" },
        })
        const cached = namesOf(
          listOf(await viewer.client.get(`${API}/services`))
        )
        expect(cached).toEqual(before)

        // A write through the API drops the cached list...
        const touched = await admin.client.patch(`${API}/services/${id}`, {
          description: "touched",
        })
        expect(touched.status, touched.text).toBe(200)
        expect(await redis().exists(servicesKey())).toBe(0)

        // ...so the next read goes to the database again.
        const fresh = namesOf(
          listOf(await viewer.client.get(`${API}/services`))
        )
        expect(fresh).toContain("changed-behind-the-api")
        expect(await redis().exists(servicesKey())).toBe(1)
      })
    })

    describe("members", () => {
      it("are listed with what the UI needs and never a password hash", async () => {
        const response = await viewer.client.get(`${API}/members`)

        expect(response.status).toBe(200)
        const members = listOf(response)
        expect(
          members.map((member) => memberShape.parse(member).id).sort()
        ).toEqual([owner.id, admin.id, engineer.id, viewer.id].sort())
        expect(response.text).not.toMatch(/password/i)
        expect(response.text).not.toMatch(/\$2[aby]\$/)
      })

      it("change role, and the cached list follows", async () => {
        const person = await addMember(tenant, "VIEWER")
        // Members are added behind the API's back here (there is no endpoint to
        // accept an invitation yet), so drop the list the way acceptance will.
        await redis().del(membersKey())
        const roleOf = async (): Promise<string | undefined> =>
          listOf(await admin.client.get(`${API}/members`))
            .map((member) => memberShape.parse(member))
            .find((member) => member.id === person.id)?.role
        expect(await roleOf()).toBe("VIEWER")
        expect(await redis().exists(membersKey())).toBe(1)

        const promoted = await admin.client.patch(
          `${API}/members/${person.id}/role`,
          { role: "ENGINEER" }
        )

        expect(promoted.status, promoted.text).toBe(200)
        expect(promoted.body).toMatchObject({ data: { role: "ENGINEER" } })
        expect(await redis().exists(membersKey())).toBe(0)
        expect(await roleOf()).toBe("ENGINEER")
      })

      it("keep their role in an access token until it is renewed", async () => {
        const person = await addMember(tenant, "VIEWER")
        await admin.client.patch(`${API}/members/${person.id}/role`, {
          role: "ENGINEER",
        })

        // The role is read again when the token is refreshed (ADR-02).
        const refreshed = await person.client.post(`${API}/auth/refresh`)
        expect(refreshed.status, refreshed.text).toBe(200)
        const me = await person.client.get(`${API}/auth/me`)

        expect(me.body).toMatchObject({ data: { user: { role: "ENGINEER" } } })
      })

      it("cannot have their role changed by anyone below admin", async () => {
        for (const member of [engineer, viewer]) {
          const response = await member.client.patch(
            `${API}/members/${viewer.id}/role`,
            { role: "ADMIN" }
          )
          expect(response.status).toBe(403)
        }
      })

      it("cannot have the owner's role changed, or one's own", async () => {
        const owners = await admin.client.patch(
          `${API}/members/${owner.id}/role`,
          { role: "VIEWER" }
        )
        const own = await admin.client.patch(
          `${API}/members/${admin.id}/role`,
          {
            role: "VIEWER",
          }
        )
        const unknown = await admin.client.patch(
          `${API}/members/${randomUUID()}/role`,
          { role: "VIEWER" }
        )
        const invalid = await admin.client.patch(
          `${API}/members/${engineer.id}/role`,
          { role: "OWNER" }
        )

        expect(owners.status).toBe(403)
        expect(own.status).toBe(400)
        expect(own.body).toMatchObject({
          error: { code: "INVALID_ROLE_CHANGE" },
        })
        expect(unknown.status).toBe(404)
        expect(unknown.body).toMatchObject({
          error: { code: "MEMBER_NOT_FOUND" },
        })
        expect(invalid.status).toBe(400)
      })

      it("are invited without the address travelling in an event", async () => {
        const email = `invitee-${randomUUID().slice(0, 8)}@example.test`

        const invited = await admin.client.post(`${API}/members/invite`, {
          email,
          role: "ENGINEER",
        })

        expect(invited.status, invited.text).toBe(201)
        const invitation = await db().invitation.findUnique({
          where: { id: idOf(invited) },
        })
        expect(invitation).toMatchObject({
          email,
          role: "ENGINEER",
          status: "PENDING",
          invitedById: admin.id,
        })
        expect(invitation?.tokenHash).toMatch(/^[0-9a-f]{64}$/)

        const events = await db().outboxEvent.findMany({
          where: {
            organizationId: tenant.organizationId,
            type: "member.invited",
          },
        })
        expect(events.length).toBeGreaterThan(0)
        expect(JSON.stringify(events)).not.toContain(email)

        expect(
          (
            await viewer.client.post(`${API}/members/invite`, {
              email: `x-${email}`,
              role: "VIEWER",
            })
          ).status
        ).toBe(403)
      })

      it("are removed, and the rest of the removal happens on its own", async () => {
        const leaver = await addMember(tenant, "ENGINEER", "Leah Leaver")
        expect(await redis().keys(`refresh:${leaver.id}:*`)).toHaveLength(1)
        await redis().del(membersKey())
        const idsListed = async (): Promise<string[]> =>
          listOf(await viewer.client.get(`${API}/members`)).map(
            (member) => memberShape.parse(member).id
          )
        expect(await idsListed()).toContain(leaver.id)

        const removed = await admin.client.delete(`${API}/members/${leaver.id}`)

        expect(removed.status).toBe(204)
        expect(await db().user.count({ where: { id: leaver.id } })).toBe(0)
        expect(await idsListed()).not.toContain(leaver.id)

        // The sessions consumer reacts to member.removed by itself: nothing in
        // the request waited for it.
        await eventually(async () => {
          expect(await redis().keys(`refresh:${leaver.id}:*`)).toHaveLength(0)
        })
        const stillLoggedIn = await leaver.client.post(`${API}/auth/refresh`)
        expect(stillLoggedIn.status).toBe(401)

        const handled = await db().processedMessage.count({
          where: { consumer: ConsumerGroup.SESSIONS },
        })
        expect(handled).toBeGreaterThan(0)
      })

      it("cannot be removed by anyone below admin, nor oneself, nor the owner", async () => {
        const target = await addMember(tenant, "VIEWER")

        const byEngineer = await engineer.client.delete(
          `${API}/members/${target.id}`
        )
        const oneself = await admin.client.delete(`${API}/members/${admin.id}`)
        const theOwner = await admin.client.delete(`${API}/members/${owner.id}`)

        expect(byEngineer.status).toBe(403)
        expect(oneself.status).toBe(400)
        expect(oneself.body).toMatchObject({
          error: { code: "INVALID_MEMBER_REMOVAL" },
        })
        expect(theOwner.status).toBe(403)
        expect(await db().user.count({ where: { id: target.id } })).toBe(1)
      })

      it("cannot be removed while they have activity on record", async () => {
        const author = await addMember(tenant, "ENGINEER")
        const service = await createService(admin)
        await createIncident(author, service)

        const response = await admin.client.delete(
          `${API}/members/${author.id}`
        )

        expect(response.status).toBe(409)
        expect(await db().user.count({ where: { id: author.id } })).toBe(1)
      })
    })

    describe("the organization", () => {
      it("shows its name and slug to every member", async () => {
        const response = await viewer.client.get(`${API}/organizations/current`)

        expect(response.status).toBe(200)
        expect(response.body).toMatchObject({
          data: { id: tenant.organizationId, slug: expect.any(String) },
        })
      })

      it("is renamed through the cache, so the next read already shows it", async () => {
        const name = `Renamed ${randomUUID().slice(0, 8)}`

        const renamed = await admin.client.patch(
          `${API}/organizations/current`,
          { name }
        )

        expect(renamed.status, renamed.text).toBe(200)
        expect(renamed.body).toMatchObject({ data: { name } })
        const stored = await db().organization.findUnique({
          where: { id: tenant.organizationId },
        })
        expect(stored?.name).toBe(name)
        // Written to the cache by the rename itself, not by a later read.
        const cached = await redis().get(organizationKey())
        expect(
          cached === null
            ? null
            : cachedOrganizationShape.parse(JSON.parse(cached)).v.name
        ).toBe(name)
        const read = await viewer.client.get(`${API}/organizations/current`)
        expect(read.body).toMatchObject({ data: { name } })
      })

      it("is renamed by admins only", async () => {
        const response = await engineer.client.patch(
          `${API}/organizations/current`,
          { name: "Mine now" }
        )
        const blank = await admin.client.patch(`${API}/organizations/current`, {
          name: "  ",
        })

        expect(response.status).toBe(403)
        expect(blank.status).toBe(400)
      })
    })
  }
)
