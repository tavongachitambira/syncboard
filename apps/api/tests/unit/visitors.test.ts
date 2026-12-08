import { acceptEvent, NotificationType } from "@workspace/shared"
import {
  buildEvent,
  incidentSnapshot,
  notificationSnapshot,
  person,
  uuid,
} from "@workspace/shared/testing"
import { describe, expect, it } from "vitest"
import { auditVisitor } from "../../src/visitors/audit.visitor.js"
import { notificationVisitor } from "../../src/visitors/notification.visitor.js"
import {
  StatDimension,
  statsVisitor,
  type StatDelta,
} from "../../src/visitors/stats.visitor.js"

const audit = (event: Parameters<typeof acceptEvent>[0]) =>
  acceptEvent(event, auditVisitor)
const deltas = (event: Parameters<typeof acceptEvent>[0]) =>
  acceptEvent(event, statsVisitor)
const intents = (event: Parameters<typeof acceptEvent>[0]) =>
  acceptEvent(event, notificationVisitor)

describe("audit visitor: one audit entry per action", () => {
  const incident = incidentSnapshot({ severity: "HIGH", title: "DB is slow" })
  const incidentId = incident.id

  it("audits creation with identifiers and attributes, not free text beyond the title", () => {
    const entry = audit(
      buildEvent("incident.created", {
        incident,
        serviceOwnerId: uuid(),
      })
    )

    expect(entry).toEqual({
      resourceType: "incident",
      resourceId: incidentId,
      metadata: {
        serviceId: incident.serviceId,
        severity: "HIGH",
        title: "DB is slow",
      },
    })
  })

  it("audits an edit once, through incident.updated", () => {
    expect(
      audit(
        buildEvent("incident.updated", {
          incident,
          changes: ["status", "severity"],
        })
      )
    ).toMatchObject({
      resourceId: incidentId,
      metadata: { changes: ["status", "severity"] },
    })
  })

  it.each([
    [
      "incident.status.changed",
      buildEvent("incident.status.changed", {
        incidentId,
        from: "OPEN",
        to: "MITIGATING",
        version: 2,
      }),
    ],
    [
      "incident.severity.changed",
      buildEvent("incident.severity.changed", {
        incidentId,
        from: "LOW",
        to: "HIGH",
        version: 2,
      }),
    ],
    [
      "incident.activity.created",
      buildEvent("incident.activity.created", {
        activity: {
          id: uuid(),
          incidentId,
          actor: person(),
          type: "STATUS_CHANGED",
          payload: {},
          createdAt: new Date().toISOString(),
        },
      }),
    ],
    [
      "notification.created",
      buildEvent("notification.created", {
        recipientId: uuid(),
        notification: notificationSnapshot(),
      }),
    ],
  ])(
    "does not audit %s: another event already records the action",
    (_t, event) => {
      expect(audit(event)).toBeNull()
    }
  )

  it("audits resolving once, through incident.resolved", () => {
    expect(
      audit(buildEvent("incident.resolved", { incident, from: "MITIGATING" }))
    ).toEqual({
      resourceType: "incident",
      resourceId: incidentId,
      metadata: { from: "MITIGATING" },
    })
  })

  it("never records what was said in a comment", () => {
    const entry = audit(
      buildEvent("incident.comment.created", {
        comment: {
          id: uuid(),
          incidentId,
          author: person(),
          content: "the customer's card number is 4111",
          createdAt: new Date().toISOString(),
        },
      })
    )

    expect(entry?.metadata).toEqual({ incidentId })
    expect(JSON.stringify(entry)).not.toContain("4111")
  })

  it("records who was assigned, and an invitation by its role, never an address", () => {
    const assignee = person()

    expect(
      audit(
        buildEvent("incident.assignment.created", {
          incidentId,
          incidentTitle: "t",
          severity: "LOW",
          assignee,
        })
      )?.metadata
    ).toEqual({ assigneeId: assignee.id })
    expect(
      audit(
        buildEvent("member.invited", { invitationId: uuid(), role: "ADMIN" })
      )?.metadata
    ).toEqual({ role: "ADMIN" })
  })
})

describe("stats visitor: counters move by +1/-1 deltas", () => {
  const key = (delta: StatDelta): string => `${delta.dimension}:${delta.key}`
  const tally = (events: Parameters<typeof acceptEvent>[0][]) => {
    const totals = new Map<string, number>()
    for (const event of events) {
      for (const delta of deltas(event)) {
        totals.set(key(delta), (totals.get(key(delta)) ?? 0) + delta.delta)
      }
    }
    // Zero entries are the same as absent ones.
    return Object.fromEntries([...totals].filter(([, total]) => total !== 0))
  }

  it("counts a new incident by status and, while unresolved, by severity", () => {
    expect(
      deltas(
        buildEvent("incident.created", {
          incident: incidentSnapshot({ status: "OPEN", severity: "HIGH" }),
          serviceOwnerId: uuid(),
        })
      )
    ).toEqual([
      { dimension: StatDimension.STATUS, key: "OPEN", delta: 1 },
      { dimension: StatDimension.ACTIVE_SEVERITY, key: "HIGH", delta: 1 },
    ])
  })

  it("does not count an incident created already resolved as active", () => {
    expect(
      deltas(
        buildEvent("incident.created", {
          incident: incidentSnapshot({ status: "RESOLVED" }),
          serviceOwnerId: uuid(),
        })
      )
    ).toEqual([{ dimension: StatDimension.STATUS, key: "RESOLVED", delta: 1 }])
  })

  it("moves a status counter from one status to the other", () => {
    expect(
      deltas(
        buildEvent("incident.status.changed", {
          incidentId: uuid(),
          from: "OPEN",
          to: "INVESTIGATING",
          version: 2,
        })
      )
    ).toEqual([
      { dimension: StatDimension.STATUS, key: "OPEN", delta: -1 },
      { dimension: StatDimension.STATUS, key: "INVESTIGATING", delta: 1 },
    ])
  })

  it("does not count events that change nothing it tracks", () => {
    expect(
      deltas(
        buildEvent("incident.comment.deleted", {
          incidentId: uuid(),
          commentId: uuid(),
        })
      )
    ).toEqual([])
    expect(
      deltas(
        buildEvent("incident.updated", {
          incident: incidentSnapshot(),
          changes: ["title"],
        })
      )
    ).toEqual([])
  })

  describe("a whole incident life, in any order", () => {
    const incident = incidentSnapshot({ status: "OPEN", severity: "HIGH" })
    const life = [
      buildEvent("incident.created", { incident, serviceOwnerId: uuid() }),
      buildEvent("incident.severity.changed", {
        incidentId: incident.id,
        from: "HIGH",
        to: "CRITICAL",
        version: 2,
      }),
      buildEvent("incident.status.changed", {
        incidentId: incident.id,
        from: "OPEN",
        to: "INVESTIGATING",
        version: 3,
      }),
      buildEvent("incident.status.changed", {
        incidentId: incident.id,
        from: "INVESTIGATING",
        to: "RESOLVED",
        version: 4,
      }),
      buildEvent("incident.resolved", {
        incident: { ...incident, severity: "CRITICAL", status: "RESOLVED" },
        from: "INVESTIGATING",
      }),
    ]

    it("ends with one resolved incident and nothing active", () => {
      expect(tally(life)).toEqual({ "status:RESOLVED": 1 })
    })

    it("reaches the same totals whatever order the events are applied in", () => {
      const permutations = (items: typeof life): (typeof life)[] =>
        items.length <= 1
          ? [items]
          : items.flatMap((item, index) =>
              permutations([
                ...items.slice(0, index),
                ...items.slice(index + 1),
              ]).map((rest) => [item, ...rest])
            )

      const all = permutations(life)

      expect(all).toHaveLength(120)
      for (const order of all) {
        expect(tally(order)).toEqual({ "status:RESOLVED": 1 })
      }
    })
  })
})

describe("notification visitor: who is told", () => {
  const actor = uuid()
  const owner = uuid()
  const [first, second] = [person(), person()]
  const created = (
    overrides: {
      assignees?: ReturnType<typeof person>[]
      actorId?: string | null
      serviceOwnerId?: string
    } = {}
  ) =>
    buildEvent(
      "incident.created",
      {
        incident: incidentSnapshot({
          title: "Checkout returns 500",
          severity: "CRITICAL",
          assignees: overrides.assignees ?? [],
        }),
        serviceOwnerId: overrides.serviceOwnerId ?? owner,
      },
      { actorId: overrides.actorId === undefined ? actor : overrides.actorId }
    )

  it("tells each assignee they were assigned, and the service owner there is a new incident", () => {
    const result = intents(created({ assignees: [first, second] }))

    expect(result.map((i) => [i.recipientId, i.type])).toEqual([
      [first.id, NotificationType.ASSIGNMENT],
      [second.id, NotificationType.ASSIGNMENT],
      [owner, NotificationType.INCIDENT_CREATED],
    ])
    expect(result[0]).toMatchObject({
      incidentTitle: "Checkout returns 500",
      severity: "CRITICAL",
      actorId: actor,
    })
  })

  it("never tells people about their own action", () => {
    const self = person({ id: actor })

    const result = intents(created({ assignees: [self, first] }))

    expect(result.map((i) => i.recipientId)).not.toContain(actor)
    expect(result.map((i) => i.recipientId)).toEqual([first.id, owner])
  })

  it("does not tell the owner of the service who created the incident", () => {
    expect(intents(created({ serviceOwnerId: actor }))).toEqual([])
  })

  it("tells an owner who is also an assignee once, as an assignee", () => {
    const result = intents(
      created({ assignees: [person({ id: owner })], serviceOwnerId: owner })
    )

    expect(result.map((i) => [i.recipientId, i.type])).toEqual([
      [owner, NotificationType.ASSIGNMENT],
    ])
  })

  it("tells everyone when the incident was not made by a person", () => {
    const result = intents(created({ assignees: [first], actorId: null }))

    expect(result.map((i) => i.recipientId)).toEqual([first.id, owner])
  })

  it("tells someone assigned later, unless they assigned themselves", () => {
    const assignment = (assignee: ReturnType<typeof person>, actorId: string) =>
      buildEvent(
        "incident.assignment.created",
        {
          incidentId: uuid(),
          incidentTitle: "DB is slow",
          severity: "HIGH",
          assignee,
        },
        { actorId }
      )

    expect(intents(assignment(first, actor))).toMatchObject([
      {
        recipientId: first.id,
        type: NotificationType.ASSIGNMENT,
        incidentTitle: "DB is slow",
        severity: "HIGH",
        actorId: actor,
      },
    ])
    expect(intents(assignment(first, first.id))).toEqual([])
  })

  it("says nothing about events that are not about someone's work", () => {
    expect(
      intents(
        buildEvent("incident.status.changed", {
          incidentId: uuid(),
          from: "OPEN",
          to: "RESOLVED",
          version: 2,
        })
      )
    ).toEqual([])
    expect(intents(buildEvent("member.removed", { memberId: uuid() }))).toEqual(
      []
    )
  })
})
