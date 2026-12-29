import {
  listIncidentsSchema,
  type IncidentStatus,
  type Severity,
} from "@workspace/shared"

export const SORTS = {
  updated: { label: "Recently updated", sort: "updatedAt", order: "desc" },
  newest: { label: "Newest first", sort: "createdAt", order: "desc" },
  oldest: { label: "Oldest first", sort: "createdAt", order: "asc" },
  // The database orders severity from Critical down, so ascending puts the most
  // severe first.
  severity: { label: "Most severe", sort: "severity", order: "asc" },
} as const

export type SortKey = keyof typeof SORTS

export const SORT_KEYS: readonly SortKey[] = [
  "updated",
  "newest",
  "oldest",
  "severity",
]

export function isSortKey(value: string): value is SortKey {
  return value in SORTS
}

export type IncidentFilters = {
  status: IncidentStatus | undefined
  severity: Severity | undefined
  serviceId: string | undefined
  q: string | undefined
  // "Assigned to me". The link stays valid for whoever opens it.
  mine: boolean
  sortKey: SortKey
  page: number
}

type Readable = { get(name: string): string | null }

// The address bar is the filter state, so a view can be refreshed or shared.
// Each value is checked on its own: one bad parameter in a hand-edited link
// does not throw away the others.
export function parseFilters(params: Readable): IncidentFilters {
  const { shape } = listIncidentsSchema
  const raw = (name: string) => params.get(name) ?? undefined

  const status = shape.status.safeParse(raw("status"))
  const severity = shape.severity.safeParse(raw("severity"))
  const serviceId = shape.serviceId.safeParse(raw("serviceId"))
  const q = shape.q.safeParse(raw("q"))
  const page = shape.page.safeParse(raw("page"))

  return {
    status: status.success ? status.data : undefined,
    severity: severity.success ? severity.data : undefined,
    serviceId: serviceId.success ? serviceId.data : undefined,
    q: q.success ? q.data?.trim() || undefined : undefined,
    mine: params.get("mine") === "1",
    sortKey: sortKeyFor(params.get("sort"), params.get("order")),
    page: page.success ? page.data : 1,
  }
}

function sortKeyFor(sort: string | null, order: string | null): SortKey {
  return (
    SORT_KEYS.find(
      (key) => SORTS[key].sort === sort && SORTS[key].order === order
    ) ??
    SORT_KEYS.find((key) => SORTS[key].sort === sort) ??
    "updated"
  )
}

// The parameters for GET /incidents.
export function toApiQuery(
  filters: IncidentFilters,
  currentUserId: string
): URLSearchParams {
  const { sort, order } = SORTS[filters.sortKey]
  const query = new URLSearchParams({
    sort,
    order,
    page: String(filters.page),
  })
  if (filters.status) query.set("status", filters.status)
  if (filters.severity) query.set("severity", filters.severity)
  if (filters.serviceId) query.set("serviceId", filters.serviceId)
  if (filters.q) query.set("q", filters.q)
  if (filters.mine) query.set("assignee", currentUserId)
  return query
}

export function hasActiveFilters(filters: IncidentFilters): boolean {
  return Boolean(
    filters.status ||
    filters.severity ||
    filters.serviceId ||
    filters.q ||
    filters.mine
  )
}
