import { describe, expect, it } from "vitest"
import { presentedToken, tokenMatches } from "../src/index.ts"

describe("tokenMatches", () => {
  it("accepts the expected token only", () => {
    expect(tokenMatches("s3cret-token-value", "s3cret-token-value")).toBe(true)
    expect(tokenMatches("s3cret-token-valuf", "s3cret-token-value")).toBe(false)
    expect(tokenMatches("short", "s3cret-token-value")).toBe(false)
    expect(tokenMatches("", "s3cret-token-value")).toBe(false)
  })

  it("rejects anything that is not a string", () => {
    expect(tokenMatches(undefined, "x")).toBe(false)
    expect(tokenMatches(["x"], "x")).toBe(false)
    expect(tokenMatches(null, "x")).toBe(false)
  })
})

describe("presentedToken", () => {
  const headers =
    (values: Record<string, string>) =>
    (name: string): string | undefined =>
      values[name]

  it("prefers X-Internal-Token", () => {
    expect(
      presentedToken(
        headers({ "x-internal-token": "a", authorization: "Bearer b" })
      )
    ).toBe("a")
  })

  it("falls back to a bearer token", () => {
    expect(presentedToken(headers({ authorization: "Bearer b" }))).toBe("b")
  })

  it("ignores other authorization schemes and absent headers", () => {
    expect(presentedToken(headers({ authorization: "Basic abc" }))).toBe(
      undefined
    )
    expect(presentedToken(headers({}))).toBe(undefined)
  })
})
