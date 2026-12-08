import { randomUUID } from "node:crypto"
import { beforeAll, describe, expect, it } from "vitest"
import {
  addMember,
  API,
  componentTestsEnabled,
  createService,
  idOf,
  listOf,
  registerTenant,
  type Member,
  type Tenant,
} from "./support/world.js"

const REPLAYED = "idempotent-replayed"

describe.skipIf(!componentTestsEnabled)("idempotent creation", () => {
  let tenant: Tenant
  let owner: Member
  let engineer: Member
  let serviceId: string

  beforeAll(async () => {
    tenant = await registerTenant("idempotency")
    owner = tenant.owner
    engineer = await addMember(tenant, "ENGINEER")
    serviceId = await createService(owner, "billing")
  })

  const key = (): string => `test-${randomUUID()}`

  const create = (
    member: Member,
    idempotencyKey: string | undefined,
    title: string,
    extra: Record<string, unknown> = {}
  ) =>
    member.client.post(
      `${API}/incidents`,
      { title, severity: "HIGH", serviceId, ...extra },
      idempotencyKey === undefined
        ? undefined
        : { "Idempotency-Key": idempotencyKey }
    )

  // Incidents in the tenant with exactly this title.
  async function countTitled(title: string): Promise<number> {
    const response = await owner.client.get(
      `${API}/incidents?limit=100&q=${encodeURIComponent(title)}`
    )
    expect(response.status, response.text).toBe(200)
    return listOf(response).filter(
      (incident) =>
        typeof incident === "object" &&
        incident !== null &&
        "title" in incident &&
        incident.title === title
    ).length
  }

  it("answers a repeat with the first response and creates nothing twice", async () => {
    const idempotencyKey = key()
    const title = `Repeated ${randomUUID()}`

    const first = await create(owner, idempotencyKey, title)
    const second = await create(owner, idempotencyKey, title)

    expect(first.status, first.text).toBe(201)
    expect(first.headers.get(REPLAYED)).toBeNull()
    expect(second.status).toBe(201)
    expect(second.headers.get(REPLAYED)).toBe("true")
    expect(idOf(second)).toBe(idOf(first))
    expect(second.body).toEqual(first.body)
    expect(await countTitled(title)).toBe(1)
  })

  it("treats the same request written in another field order as the same", async () => {
    const idempotencyKey = key()
    const title = `Reordered ${randomUUID()}`

    const first = await owner.client.post(
      `${API}/incidents`,
      { title, severity: "LOW", serviceId },
      { "Idempotency-Key": idempotencyKey }
    )
    const second = await owner.client.post(
      `${API}/incidents`,
      { serviceId, severity: "LOW", title },
      { "Idempotency-Key": idempotencyKey }
    )

    expect(second.status).toBe(201)
    expect(second.headers.get(REPLAYED)).toBe("true")
    expect(idOf(second)).toBe(idOf(first))
  })

  it("refuses a key that is reused for a different request", async () => {
    const idempotencyKey = key()
    const title = `Original ${randomUUID()}`
    await create(owner, idempotencyKey, title)

    const other = await create(owner, idempotencyKey, `${title} but different`)

    expect(other.status).toBe(422)
    expect(other.body).toMatchObject({
      error: { code: "IDEMPOTENCY_KEY_REUSED" },
    })
    expect(await countTitled(`${title} but different`)).toBe(0)
  })

  it("keeps one person's keys apart from another's", async () => {
    const idempotencyKey = key()
    const title = `Shared key ${randomUUID()}`

    const mine = await create(owner, idempotencyKey, title)
    const theirs = await create(engineer, idempotencyKey, title)

    expect(mine.status).toBe(201)
    expect(theirs.status).toBe(201)
    expect(theirs.headers.get(REPLAYED)).toBeNull()
    expect(idOf(theirs)).not.toBe(idOf(mine))
    expect(await countTitled(title)).toBe(2)
  })

  it("does nothing special without a key", async () => {
    const title = `No key ${randomUUID()}`

    const first = await create(owner, undefined, title)
    const second = await create(owner, undefined, title)

    expect(first.status).toBe(201)
    expect(second.status).toBe(201)
    expect(idOf(second)).not.toBe(idOf(first))
    expect(await countTitled(title)).toBe(2)
  })

  it("creates one incident when the same request arrives many times at once", async () => {
    const idempotencyKey = key()
    const title = `Concurrent ${randomUUID()}`

    const responses = await Promise.all(
      Array.from({ length: 8 }, () => create(owner, idempotencyKey, title))
    )

    // One request does the work. The others either find it still running (409,
    // retry later) or find it finished (the same response again).
    const created = responses.filter((response) => response.status === 201)
    const waiting = responses.filter((response) => response.status === 409)
    expect(created.length + waiting.length).toBe(responses.length)
    expect(created.length).toBeGreaterThanOrEqual(1)
    expect(new Set(created.map(idOf)).size).toBe(1)
    expect(
      created.filter((response) => response.headers.get(REPLAYED) === null)
    ).toHaveLength(1)
    for (const response of waiting) {
      expect(response.body).toMatchObject({
        error: { code: "REQUEST_IN_PROGRESS" },
      })
    }
    expect(await countTitled(title)).toBe(1)
  })

  it("does not record a request that failed, so the client can try again", async () => {
    const idempotencyKey = key()
    const title = `Failed first ${randomUUID()}`

    const failed = await create(owner, idempotencyKey, title, {
      serviceId: randomUUID(),
    })
    expect(failed.status).toBeGreaterThanOrEqual(400)
    expect(failed.status).toBeLessThan(500)

    const retried = await create(owner, idempotencyKey, title)

    expect(retried.status, retried.text).toBe(201)
    expect(retried.headers.get(REPLAYED)).toBeNull()
  })

  it("rejects a key that is not made of visible characters", async () => {
    const response = await create(owner, "has spaces and / slashes", "Bad key")

    expect(response.status).toBe(400)
    expect(response.body).toMatchObject({ error: { code: "VALIDATION_ERROR" } })
  })
})
