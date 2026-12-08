import { ErrorCode, IncidentStatus } from "@workspace/shared"
import { BusinessError } from "../../lib/errors.js"

// Every status except the final one. PATCH moves an incident between these;
// reaching RESOLVED is a separate operation (resolve).
export type ActiveStatus = Exclude<IncidentStatus, "RESOLVED">

// State pattern: what an incident may do depends on the state it is in, and
// each state answers for itself. The aggregate asks its current state instead
// of testing `status === "RESOLVED"` wherever the rule matters, so the rules of
// a state live in one class and a new state is a new class.
export interface IncidentState {
  readonly status: IncidentStatus
  // Throws when an incident in this state may not be edited.
  assertEditable(): void
  // The state after moving to `target`.
  moveTo(target: ActiveStatus): IncidentState
  // The state after resolving.
  resolve(): IncidentState
}

// OPEN, INVESTIGATING and MITIGATING. Responders move an incident back and
// forth between them as the situation changes (a failed mitigation reopens
// the investigation), so any move between them is allowed; resolving is
// allowed from each.
class ActiveState implements IncidentState {
  constructor(readonly status: ActiveStatus) {}

  assertEditable(): void {
    // Active incidents can be edited.
  }

  moveTo(target: ActiveStatus): IncidentState {
    return stateFor(target)
  }

  resolve(): IncidentState {
    return RESOLVED
  }
}

// Final. A resolved incident is a closed record: no edits, no moves, no second
// resolution.
class ResolvedState implements IncidentState {
  readonly status = IncidentStatus.RESOLVED

  assertEditable(): never {
    throw new BusinessError(
      ErrorCode.INCIDENT_ALREADY_RESOLVED,
      "A resolved incident cannot be modified."
    )
  }

  moveTo(): never {
    return this.assertEditable()
  }

  resolve(): never {
    throw new BusinessError(
      ErrorCode.INCIDENT_ALREADY_RESOLVED,
      "Incident is already resolved."
    )
  }
}

// Flyweight: states hold nothing that differs between incidents, so one shared
// instance per status serves every incident instead of one object per
// incident.
const RESOLVED = new ResolvedState()
const ACTIVE: Record<ActiveStatus, IncidentState> = {
  [IncidentStatus.OPEN]: new ActiveState(IncidentStatus.OPEN),
  [IncidentStatus.INVESTIGATING]: new ActiveState(IncidentStatus.INVESTIGATING),
  [IncidentStatus.MITIGATING]: new ActiveState(IncidentStatus.MITIGATING),
}

export function stateFor(status: IncidentStatus): IncidentState {
  return status === IncidentStatus.RESOLVED ? RESOLVED : ACTIVE[status]
}
