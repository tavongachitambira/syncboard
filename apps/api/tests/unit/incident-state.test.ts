import { ErrorCode } from "@workspace/shared"
import { describe, expect, it } from "vitest"
import { stateFor } from "../../src/modules/incidents/incident.state.js"
import { thrown } from "../support/thrown.js"

const active = ["OPEN", "INVESTIGATING", "MITIGATING"] as const

describe("incident state", () => {
  describe.each(active)("%s", (from) => {
    it("may move to any active status", () => {
      for (const to of active) {
        expect(stateFor(from).moveTo(to).status).toBe(to)
      }
    })

    it("may be edited and may be resolved", () => {
      expect(() => stateFor(from).assertEditable()).not.toThrow()
      expect(stateFor(from).resolve().status).toBe("RESOLVED")
    })
  })

  describe("RESOLVED", () => {
    const resolved = stateFor("RESOLVED")
    const refusals = {
      "an edit": () => resolved.assertEditable(),
      "a move": () => resolved.moveTo("OPEN"),
      "a second resolution": () => resolved.resolve(),
    }

    it.each(Object.entries(refusals))(
      "refuses %s with a 422 INCIDENT_ALREADY_RESOLVED",
      (_name, attempt) => {
        expect(thrown(attempt)).toMatchObject({
          code: ErrorCode.INCIDENT_ALREADY_RESOLVED,
          statusCode: 422,
        })
      }
    )
  })

  it("shares one instance per status instead of one per incident (flyweight)", () => {
    expect(stateFor("OPEN")).toBe(stateFor("OPEN"))
    expect(stateFor("OPEN").moveTo("MITIGATING")).toBe(stateFor("MITIGATING"))
    expect(stateFor("INVESTIGATING").resolve()).toBe(stateFor("RESOLVED"))
  })
})
