import type { NotificationType } from "@workspace/shared"

// A notification that has not been stored yet.
//
// Prototype: a draft knows how to copy itself. Each kind of notification keeps
// one template draft holding what never changes (its `kind`, how the client
// should render it) and every notification is a clone of that template with the
// recipient and the specifics filled in. Nothing is rebuilt from scratch, and
// the template can never be changed by accident because clone() deep-copies it.
export class NotificationDraft {
  constructor(
    readonly type: NotificationType,
    readonly payload: Readonly<Record<string, unknown>>,
    readonly organizationId = "",
    readonly recipientId = ""
  ) {}

  clone(
    changes: {
      organizationId?: string
      recipientId?: string
      payload?: Record<string, unknown>
    } = {}
  ): NotificationDraft {
    return new NotificationDraft(
      this.type,
      { ...structuredClone(this.payload), ...changes.payload },
      changes.organizationId ?? this.organizationId,
      changes.recipientId ?? this.recipientId
    )
  }
}
