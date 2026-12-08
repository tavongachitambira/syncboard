import { NotificationType } from "@workspace/shared"
import { uuid } from "@workspace/shared/testing"
import { describe, expect, it } from "vitest"
import { NotificationDraft } from "../../src/modules/notifications/notification.draft.js"
import {
  AssignmentNotificationCreator,
  IncidentCreatedNotificationCreator,
  notificationCreators,
} from "../../src/modules/notifications/notification.creators.js"
import type { NotificationIntent } from "../../src/modules/notifications/notification.intent.js"

const intent = (
  type: NotificationType,
  overrides: Partial<NotificationIntent> = {}
): NotificationIntent => ({
  organizationId: uuid(),
  recipientId: uuid(),
  type,
  incidentId: uuid(),
  incidentTitle: "Checkout returns 500",
  severity: "HIGH",
  actorId: uuid(),
  ...overrides,
})

describe("notification creators (factory method)", () => {
  it("builds an assignment from the intent", () => {
    const source = intent(NotificationType.ASSIGNMENT)

    const draft = new AssignmentNotificationCreator().createDraft(source)

    expect(draft).toMatchObject({
      type: NotificationType.ASSIGNMENT,
      organizationId: source.organizationId,
      recipientId: source.recipientId,
      payload: {
        kind: "incident.assigned",
        incidentId: source.incidentId,
        title: "Checkout returns 500",
        severity: "HIGH",
        assignedById: source.actorId,
      },
    })
  })

  it("builds an incident-created notice with who created it", () => {
    const source = intent(NotificationType.INCIDENT_CREATED)

    const draft = new IncidentCreatedNotificationCreator().createDraft(source)

    expect(draft).toMatchObject({
      type: NotificationType.INCIDENT_CREATED,
      payload: { kind: "incident.created", createdById: source.actorId },
    })
  })

  it("has a creator for every type something produces, and says which has none", () => {
    expect(Object.keys(notificationCreators).sort()).toEqual(
      Object.values(NotificationType).sort()
    )
    expect(notificationCreators[NotificationType.ASSIGNMENT]).toBeInstanceOf(
      AssignmentNotificationCreator
    )
    // Nothing produces mentions yet.
    expect(notificationCreators[NotificationType.MENTION]).toBeUndefined()
  })
})

describe("notification draft (prototype)", () => {
  const template = new NotificationDraft(NotificationType.ASSIGNMENT, {
    kind: "incident.assigned",
    nested: { keep: true },
  })

  it("copies the template with the specifics filled in", () => {
    const copy = template.clone({
      organizationId: "org",
      recipientId: "user",
      payload: { incidentId: "i-1" },
    })

    expect(copy).toMatchObject({
      type: NotificationType.ASSIGNMENT,
      organizationId: "org",
      recipientId: "user",
      payload: { kind: "incident.assigned", incidentId: "i-1" },
    })
  })

  it("never shares state with the template, so filling one cannot change the next", () => {
    const copy = template.clone({ payload: { incidentId: "i-1" } })

    expect(copy.payload.nested).toEqual(template.payload.nested)
    expect(copy.payload.nested).not.toBe(template.payload.nested)
    expect(template.payload).not.toHaveProperty("incidentId")
  })

  it("two drafts from one creator are independent", () => {
    const creator = new AssignmentNotificationCreator()
    const a = creator.createDraft(intent(NotificationType.ASSIGNMENT))
    const b = creator.createDraft(intent(NotificationType.ASSIGNMENT))

    expect(a).not.toBe(b)
    expect(a.payload).not.toBe(b.payload)
    expect(a.recipientId).not.toBe(b.recipientId)
  })
})
