import type { IncidentStatus, Severity } from "@workspace/shared"
import {
  stateFor,
  type ActiveStatus,
  type IncidentState,
} from "./incident.state.js"

// Memento: the whole of an incident's state at one moment, as plain data that
// carries no behaviour. It is what the aggregate hands out to be stored,
// compared or replayed, and what it is rebuilt from, so nothing outside the
// aggregate can change an incident except through its rules.
export type IncidentMemento = Readonly<{
  id: string
  organizationId: string
  serviceId: string
  title: string
  severity: Severity
  status: IncidentStatus
  version: number
  assigneeIds: readonly string[]
  createdAt: Date
  updatedAt: Date
  resolvedAt: Date | null
}>

export type IncidentChange =
  | { kind: "title"; from: string; to: string }
  | { kind: "severity"; from: Severity; to: Severity }
  | { kind: "status"; from: IncidentStatus; to: IncidentStatus }

export type StatusChange = Extract<IncidentChange, { kind: "status" }>

export type IncidentEdit = {
  title?: string
  severity?: Severity
  status?: ActiveStatus
}

// The incident's rules: what may change and what that change is. It does not
// touch the database; command handlers load it from a memento, ask it to change,
// and persist what it reports.
export class IncidentAggregate {
  private title: string
  private severity: Severity
  private state: IncidentState
  private resolvedAt: Date | null

  private constructor(private readonly loadedAs: IncidentMemento) {
    this.title = loadedAs.title
    this.severity = loadedAs.severity
    this.state = stateFor(loadedAs.status)
    this.resolvedAt = loadedAs.resolvedAt
  }

  static restore(memento: IncidentMemento): IncidentAggregate {
    return new IncidentAggregate(memento)
  }

  // The state it was restored from, unaffected by changes made since.
  get before(): IncidentMemento {
    return this.loadedAs
  }

  snapshot(): IncidentMemento {
    return {
      ...this.loadedAs,
      title: this.title,
      severity: this.severity,
      status: this.state.status,
      resolvedAt: this.resolvedAt,
    }
  }

  // Throws when the incident is closed to changes (everything that is not an
  // edit of its own fields, such as assignments, asks first).
  assertEditable(): void {
    this.state.assertEditable()
  }

  // Applies the fields that differ from the current state and reports each
  // difference. A resolved incident refuses.
  edit(fields: IncidentEdit): IncidentChange[] {
    this.state.assertEditable()
    const changes: IncidentChange[] = []

    if (fields.title !== undefined && fields.title !== this.title) {
      changes.push({ kind: "title", from: this.title, to: fields.title })
      this.title = fields.title
    }
    if (fields.severity !== undefined && fields.severity !== this.severity) {
      changes.push({
        kind: "severity",
        from: this.severity,
        to: fields.severity,
      })
      this.severity = fields.severity
    }
    if (fields.status !== undefined && fields.status !== this.state.status) {
      const next = this.state.moveTo(fields.status)
      changes.push({ kind: "status", from: this.state.status, to: next.status })
      this.state = next
    }
    return changes
  }

  resolve(at: Date): StatusChange {
    const next = this.state.resolve()
    const change: StatusChange = {
      kind: "status",
      from: this.state.status,
      to: next.status,
    }
    this.state = next
    this.resolvedAt = at
    return change
  }
}
