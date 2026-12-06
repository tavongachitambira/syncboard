import { ActivityType } from "@workspace/shared"
import { uuid } from "@workspace/shared/testing"
import { describe, expect, it } from "vitest"
import {
  differences,
  replay,
  type ActivityRecord,
} from "../../src/modules/incidents/incident.history.js"

const actorId = uuid()
const [alice, bob] = [uuid(), uuid()]

let tick = 0
function activity(
  type: ActivityRecord["type"],
  payload: unknown,
  overrides: Partial<ActivityRecord> = {}
): ActivityRecord {
  tick += 1
  return {
    id: `activity-${String(tick).padStart(4, "0")}`,
    type,
    actorId,
    payload,
    createdAt: new Date(Date.UTC(2026, 11, 1, 10, 0, tick)),
    ...overrides,
  }
}

const created = (assigneeIds?: string[]) =>
  activity(ActivityType.INCIDENT_CREATED, {
    title: "Checkout returns 500",
    severity: "HIGH",
    ...(assigneeIds !== undefined && { assigneeIds }),
  })

describe("incident history (derived from the activity trail)", () => {
  const trail = (): ActivityRecord[] => [
    created([alice]),
    activity(ActivityType.STATUS_CHANGED, { to: "INVESTIGATING" }),
    activity(ActivityType.SEVERITY_CHANGED, { to: "CRITICAL" }),
    activity(ActivityType.TITLE_CHANGED, { to: "Checkout is down" }),
    activity(ActivityType.ASSIGNED, { userId: bob }),
    activity(ActivityType.UNASSIGNED, { userId: alice }),
    activity(ActivityType.RESOLVED, {}),
  ]

  it("replays the trail into the incident's current state", () => {
    expect(replay(trail()).final).toEqual({
      title: "Checkout is down",
      severity: "CRITICAL",
      status: "RESOLVED",
      assigneeIds: [bob],
    })
  })

  it("records the state after every step, in order", () => {
    const { timeline } = replay(trail())

    expect(timeline.map((entry) => entry.type)).toEqual([
      "INCIDENT_CREATED",
      "STATUS_CHANGED",
      "SEVERITY_CHANGED",
      "TITLE_CHANGED",
      "ASSIGNED",
      "UNASSIGNED",
      "RESOLVED",
    ])
    expect(timeline[1]?.state).toMatchObject({
      status: "INVESTIGATING",
      severity: "HIGH",
    })
    expect(timeline[2]?.state).toMatchObject({
      status: "INVESTIGATING",
      severity: "CRITICAL",
    })
  })

  it("does not depend on the order the rows come back in", () => {
    const rows = trail()

    expect(replay([...rows].reverse())).toEqual(replay(rows))
  })

  it("breaks a tie on timestamp by id, so replay is deterministic", () => {
    const at = new Date("2026-12-01T10:00:00Z")
    const first = activity(
      ActivityType.INCIDENT_CREATED,
      { title: "t", severity: "LOW" },
      { id: "a", createdAt: at }
    )
    const second = activity(
      ActivityType.STATUS_CHANGED,
      { to: "MITIGATING" },
      { id: "b", createdAt: at }
    )

    expect(replay([second, first]).final?.status).toBe("MITIGATING")
  })

  it("skips comments: they do not change the incident", () => {
    const { timeline, final } = replay([
      created([]),
      activity(ActivityType.COMMENT_ADDED, { commentId: uuid() }),
    ])

    expect(timeline).toHaveLength(1)
    expect(final?.status).toBe("OPEN")
  })

  it("applies an assignment twice as once and an unassignment of nobody as nothing", () => {
    const { final } = replay([
      created([]),
      activity(ActivityType.ASSIGNED, { userId: alice }),
      activity(ActivityType.ASSIGNED, { userId: alice }),
      activity(ActivityType.UNASSIGNED, { userId: bob }),
    ])

    expect(final?.assigneeIds).toEqual([alice])
  })

  describe("when the trail cannot be replayed", () => {
    it("has no final state if it does not start with creation", () => {
      const { final, timeline } = replay([
        activity(ActivityType.STATUS_CHANGED, { to: "MITIGATING" }),
      ])

      expect(final).toBeNull()
      expect(timeline).toEqual([])
    })

    it("has no final state if an entry is malformed, keeping the steps before it", () => {
      const { final, timeline } = replay([
        created([]),
        activity(ActivityType.STATUS_CHANGED, { to: "NOT_A_STATUS" }),
        activity(ActivityType.SEVERITY_CHANGED, { to: "LOW" }),
      ])

      expect(final).toBeNull()
      expect(timeline).toHaveLength(1)
    })

    it("has no final state if the creation entry is malformed", () => {
      expect(
        replay([activity(ActivityType.INCIDENT_CREATED, { title: 3 })]).final
      ).toBeNull()
    })
  })

  describe("comparison with the stored incident", () => {
    const stored = {
      title: "Checkout is down",
      severity: "CRITICAL" as const,
      status: "RESOLVED" as const,
      assigneeIds: [bob],
    }

    it("finds no differences when the stored row agrees with the trail", () => {
      expect(differences(replay(trail()), stored)).toEqual([])
    })

    it("names every field that disagrees", () => {
      expect(
        differences(replay(trail()), {
          title: "Edited behind the trail's back",
          severity: "LOW",
          status: "OPEN",
          assigneeIds: [alice],
        })
      ).toEqual(["title", "severity", "status", "assignees"])
    })

    it("compares assignees as a set", () => {
      const rows = [created([alice, bob])]

      expect(
        differences(replay(rows), {
          title: "Checkout returns 500",
          severity: "HIGH",
          status: "OPEN",
          assigneeIds: [bob, alice],
        })
      ).toEqual([])
    })

    it("does not compare assignees for incidents created before they were recorded", () => {
      const legacy = replay([created()])

      expect(
        differences(legacy, {
          title: "Checkout returns 500",
          severity: "HIGH",
          status: "OPEN",
          assigneeIds: [alice],
        })
      ).toEqual([])
    })

    it("says nothing when there is no replayed state to compare", () => {
      expect(differences(replay([]), stored)).toBeNull()
    })
  })
})
