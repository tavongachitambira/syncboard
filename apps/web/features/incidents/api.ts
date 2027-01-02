import type {
  ActivityResponse,
  AssignMemberInput,
  CreateIncidentInput,
  CreateServiceInput,
  DashboardResponse,
  IncidentResponse,
  PaginationMeta,
  ServiceResponse,
  UpdateIncidentInput,
  UserResponse,
} from "@workspace/shared"
import { apiFetch, apiFetchPage } from "@/lib/api"

// Lists and timelines can be answered by a read replica, and the dashboard is
// cached for a few seconds, so a read made straight after a write could miss
// it. For a short while after this tab changes something, ask the API for its
// primary copy instead.
const STRONG_READS_MS = 30_000

let lastWriteAt = 0

function readOptions(): { consistency?: "strong" } {
  return Date.now() - lastWriteAt < STRONG_READS_MS
    ? { consistency: "strong" }
    : {}
}

// Call when someone else has changed something: a replica may not have it yet.
export function expectChanges(): void {
  lastWriteAt = Date.now()
}

async function write<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request()
  } finally {
    // After a failure too: a lost response can still mean the change landed.
    lastWriteAt = Date.now()
  }
}

function incidentPath(incidentId: string): string {
  return `/incidents/${encodeURIComponent(incidentId)}`
}

export function listIncidents(
  query: URLSearchParams
): Promise<{ data: IncidentResponse[]; pagination: PaginationMeta }> {
  return apiFetchPage<IncidentResponse>(`/incidents?${query}`, readOptions())
}

export function getIncident(incidentId: string): Promise<IncidentResponse> {
  return apiFetch<IncidentResponse>(incidentPath(incidentId), readOptions())
}

export function listActivities(
  incidentId: string
): Promise<ActivityResponse[]> {
  return apiFetch<ActivityResponse[]>(
    `${incidentPath(incidentId)}/activities`,
    readOptions()
  )
}

export function listServices(): Promise<ServiceResponse[]> {
  return apiFetch<ServiceResponse[]>("/services", readOptions())
}

export function getDashboard(): Promise<DashboardResponse> {
  return apiFetch<DashboardResponse>("/bff/dashboard", readOptions())
}

export function listMembers(): Promise<UserResponse[]> {
  return apiFetch<UserResponse[]>("/members", readOptions())
}

// Sending the same input with the same key again returns the incident made the
// first time, so a retry after a lost answer is safe.
export function createIncident(
  input: CreateIncidentInput,
  idempotencyKey: string
): Promise<IncidentResponse> {
  return write(() =>
    apiFetch<IncidentResponse>("/incidents", {
      method: "POST",
      body: input,
      idempotencyKey,
    })
  )
}

export function createService(
  input: CreateServiceInput
): Promise<ServiceResponse> {
  return write(() =>
    apiFetch<ServiceResponse>("/services", { method: "POST", body: input })
  )
}

// The version in `input` is the one the person was looking at; the API answers
// 409 CONFLICT if the incident has changed since.
export function updateIncident(
  incidentId: string,
  input: UpdateIncidentInput
): Promise<IncidentResponse> {
  return write(() =>
    apiFetch<IncidentResponse>(incidentPath(incidentId), {
      method: "PATCH",
      body: input,
    })
  )
}

export function resolveIncident(incidentId: string): Promise<IncidentResponse> {
  return write(() =>
    apiFetch<IncidentResponse>(`${incidentPath(incidentId)}/resolve`, {
      method: "POST",
    })
  )
}

// Assigning leaves the incident's version alone, so there is nothing to send
// along: the API refuses someone already assigned, or already removed.
export function assignMember(
  incidentId: string,
  input: AssignMemberInput
): Promise<IncidentResponse> {
  return write(() =>
    apiFetch<IncidentResponse>(`${incidentPath(incidentId)}/assignments`, {
      method: "POST",
      body: input,
    })
  )
}

export function unassignMember(
  incidentId: string,
  memberId: string
): Promise<IncidentResponse> {
  return write(() =>
    apiFetch<IncidentResponse>(
      `${incidentPath(incidentId)}/assignments/${encodeURIComponent(memberId)}`,
      { method: "DELETE" }
    )
  )
}
