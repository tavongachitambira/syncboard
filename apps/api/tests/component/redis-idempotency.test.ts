import { randomUUID } from "node:crypto"
import { describe, expect, it } from "vitest"
import {
  idempotently,
  RedisIdempotencyStore,
  type IdempotencyEntry,
} from "../../src/lib/idempotency.js"
import { rejection } from "../support/thrown.js"
import { componentTestsEnabled, redis } from "./support/world.js"

const inProgress: IdempotencyEntry = {
  state: "in_progress",
  fingerprint: "same-request",
}

// The store the API really uses, against a real Redis: the in-memory store the
// unit tests use cannot show that the claim is atomic across connections.
describe.skipIf(!componentTestsEnabled)("the Redis idempotency store", () => {
  const key = (): string => `idem:test:${randomUUID()}`

  it("gives a key to exactly one of many simultaneous claims", async () => {
    const store = new RedisIdempotencyStore(redis())
    const held = key()

    const answers = await Promise.all(
      Array.from({ length: 25 }, () => store.claim(held, inProgress, 30))
    )

    expect(answers.filter((answer) => answer === null)).toHaveLength(1)
    for (const answer of answers.filter((entry) => entry !== null)) {
      expect(answer).toEqual(inProgress)
    }
  })

  it("hands out the recorded response once the work is saved", async () => {
    const store = new RedisIdempotencyStore(redis())
    const held = key()
    await store.claim(held, inProgress, 30)

    await store.save(
      held,
      {
        state: "done",
        fingerprint: "same-request",
        status: 201,
        body: { data: { id: "abc" } },
      },
      30
    )

    expect(await store.claim(held, inProgress, 30)).toEqual({
      state: "done",
      fingerprint: "same-request",
      status: 201,
      body: { data: { id: "abc" } },
    })
  })

  it("frees a key that is released, and one that expires", async () => {
    const store = new RedisIdempotencyStore(redis())
    const released = key()
    const expiring = key()
    await store.claim(released, inProgress, 30)
    await store.claim(expiring, inProgress, 1)

    await store.release(released)
    await new Promise((resolve) => setTimeout(resolve, 1_200))

    expect(await store.claim(released, inProgress, 30)).toBeNull()
    expect(await store.claim(expiring, inProgress, 30)).toBeNull()
  })

  it("refuses to overwrite something it did not write", async () => {
    const store = new RedisIdempotencyStore(redis())
    const held = key()
    await redis().set(held, "not an entry", "EX", 30)

    const failure = await rejection(() => store.claim(held, inProgress, 30))

    expect(failure).toMatchObject({
      message: expect.stringContaining("Unreadable idempotency entry"),
    })
    expect(await redis().get(held)).toBe("not an entry")
  })

  it("runs the work once when the same request arrives many times at once", async () => {
    const store = new RedisIdempotencyStore(redis())
    const options = {
      store,
      key: randomUUID(),
      scope: `test:${randomUUID()}`,
      input: { title: "same" },
    }
    let runs = 0
    const work = async () => {
      runs += 1
      await new Promise((resolve) => setTimeout(resolve, 150))
      return { status: 201, body: { id: "created" } }
    }

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => idempotently(options, work))
    )
    // Once the first has finished, a repeat gets its answer.
    const replay = await idempotently(options, work)

    expect(runs).toBe(1)
    expect(
      results.filter(
        (result) => result.status === "fulfilled" && !result.value.replayed
      )
    ).toHaveLength(1)
    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason).toMatchObject({ code: "REQUEST_IN_PROGRESS" })
      }
    }
    expect(replay).toEqual({
      status: 201,
      body: { id: "created" },
      replayed: true,
    })
  })
})
