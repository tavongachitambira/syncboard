import { ErrorCode } from "@workspace/shared"
import { uuid } from "@workspace/shared/testing"
import { describe, expect, it } from "vitest"
import {
  IncidentAggregate,
  type IncidentMemento,
} from "../../src/modules/incidents/incident.aggregate.js"
import { thrown } from "../support/thrown.js"

function memento(overrides: Partial<IncidentMemento> = {}): IncidentMemento {
  return {
    id: uuid(),
    organizationId: uuid(),
    serviceId: uuid(),
    title: "Checkout returns 500",
    severity: "HIGH",
    status: "OPEN",
    version: 4,
    assigneeIds: [],
    createdAt: new Date("2026-12-01T10:00:00Z"),
    updatedAt: new Date("2026-12-01T10:05:00Z"),
    resolvedAt: null,
    ...overrides,
  }
}

describe("incident aggregate", () => {
  describe("restore and snapshot", () => {
    it("gives back what it was restored from when nothing changed", () => {
      const loaded = memento()

      expect(IncidentAggregate.restore(loaded).snapshot()).toEqual(loaded)
    })

    it("keeps the state it was loaded in, whatever changes afterwards", () => {
      const loaded = memento()
      const incident = IncidentAggregate.restore(loaded)

      incident.edit({ title: "Renamed", severity: "LOW", status: "MITIGATING" })

      expect(incident.before).toEqual(loaded)
      expect(incident.snapshot()).toMatchObject({
        title: "Renamed",
        severity: "LOW",
        status: "MITIGATING",
      })
    })
  })

  describe("edit", () => {
    it("reports each field that changed, with its old and new value", () => {
      const incident = IncidentAggregate.restore(memento())

      expect(
        incident.edit({
          title: "Checkout is down",
          severity: "CRITICAL",
          status: "INVESTIGATING",
        })
      ).toEqual([
        { kind: "title", from: "Checkout returns 500", to: "Checkout is down" },
        { kind: "severity", from: "HIGH", to: "CRITICAL" },
        { kind: "status", from: "OPEN", to: "INVESTIGATING" },
      ])
    })

    it("ignores fields that are absent or already have that value", () => {
      const incident = IncidentAggregate.restore(memento())

      expect(
        incident.edit({
          title: "Checkout returns 500",
          severity: "HIGH",
          status: "OPEN",
        })
      ).toEqual([])
      expect(incident.edit({})).toEqual([])
    })

    it("lets responders move back to an earlier active status", () => {
      const incident = IncidentAggregate.restore(
        memento({ status: "MITIGATING" })
      )

      expect(incident.edit({ status: "INVESTIGATING" })).toEqual([
        { kind: "status", from: "MITIGATING", to: "INVESTIGATING" },
      ])
    })
  })

  describe("resolve", () => {
    it("moves to RESOLVED from wherever it was and records when", () => {
      const at = new Date("2026-12-02T08:30:00Z")
      const incident = IncidentAggregate.restore(
        memento({ status: "MITIGATING" })
      )

      expect(incident.resolve(at)).toEqual({
        kind: "status",
        from: "MITIGATING",
        to: "RESOLVED",
      })
      expect(incident.snapshot()).toMatchObject({
        status: "RESOLVED",
        resolvedAt: at,
      })
    })

    it("leaves the version to the command that persists it", () => {
      const incident = IncidentAggregate.restore(memento({ version: 4 }))

      incident.resolve(new Date())

      expect(incident.snapshot().version).toBe(4)
    })
  })

  describe("once resolved", () => {
    const resolved = (): IncidentAggregate =>
      IncidentAggregate.restore(
        memento({ status: "RESOLVED", resolvedAt: new Date() })
      )
    const expected = {
      code: ErrorCode.INCIDENT_ALREADY_RESOLVED,
      statusCode: 422,
    }

    it("refuses edits and leaves the incident as it was", () => {
      const incident = resolved()
      const before = incident.snapshot()

      expect(thrown(() => incident.edit({ title: "Late edit" }))).toMatchObject(
        expected
      )
      expect(incident.snapshot()).toEqual(before)
    })

    it("refuses to be resolved again", () => {
      expect(thrown(() => resolved().resolve(new Date()))).toMatchObject(
        expected
      )
    })

    it("refuses anything that asks whether it is editable", () => {
      expect(thrown(() => resolved().assertEditable())).toMatchObject(expected)
    })
  })
})
