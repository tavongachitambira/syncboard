import type { IncidentResponse, IncidentStatsResponse } from "./incident.ts"

export type ServiceSummary = { id: string; name: string }

// What the dashboard screen needs, composed from several reads in one request.
// A part that could not be loaded is null and named in `degraded`, so the
// screen shows what it has instead of failing as a whole.
export type DashboardResponse = {
  stats: IncidentStatsResponse | null
  // The most recently updated incidents that are not resolved.
  activeIncidents: IncidentResponse[] | null
  services: ServiceSummary[] | null
  unreadNotifications: number | null
  degraded: string[]
}
