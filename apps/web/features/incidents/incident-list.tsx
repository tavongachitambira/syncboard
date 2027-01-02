"use client"

import {
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import Link from "next/link"
import { usePathname, useSearchParams } from "next/navigation"
import { RefreshCwIcon, SearchIcon, SirenIcon } from "lucide-react"
import { IncidentStatus, Severity } from "@workspace/shared"

import { Banner } from "@components/banner"
import { Button } from "@components/button"
import { EmptyState } from "@components/empty-state"
import { ErrorState } from "@components/error-state"
import { ClearAll, FilterChip, ResultCount } from "@components/filter-chips"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@components/input-group"
import { Pagination } from "@components/pagination"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@components/select"
import { SEVERITY_LABEL, STATUS_LABEL } from "@components/status"
import { useDeferredBusy } from "@workspace/ui/hooks/use-deferred-busy"
import { useSession } from "@/features/dashboard/session"
import { useResource } from "@/hooks/use-resource"
import { listIncidents, listServices } from "./api"
import {
  hasActiveFilters,
  isSortKey,
  parseFilters,
  SORT_KEYS,
  SORTS,
  toApiQuery,
} from "./filters"
import { describeError } from "./format"
import { IncidentTable } from "./incident-table"
import { LiveBadge } from "./live-badge"
import { NewIncidentButton } from "./new-incident-button"
import { canRespond } from "./permissions"
import { useLiveIncidentList } from "./use-live-incident-list"

const ALL = "all"
const SEARCH_DELAY_MS = 300

function FilterSelect({
  label,
  value,
  allLabel,
  options,
  onChange,
}: {
  label: string
  value: string | undefined
  allLabel: string
  options: readonly { value: string; label: string }[]
  onChange: (value: string | undefined) => void
}) {
  return (
    <Select
      value={value ?? ALL}
      onValueChange={(next) => onChange(next === ALL ? undefined : next)}
    >
      <SelectTrigger size="sm" aria-label={label} className="sm:w-auto">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>{allLabel}</SelectItem>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

const STATUS_OPTIONS = Object.values(IncidentStatus).map((value) => ({
  value,
  label: STATUS_LABEL[value],
}))

const SEVERITY_OPTIONS = Object.values(Severity).map((value) => ({
  value,
  label: SEVERITY_LABEL[value],
}))

// The title and the Refresh button, plus the frame shown while the page's
// JavaScript reads the address bar.
function ListHeader({
  status,
  action,
}: {
  status?: ReactNode
  action?: ReactNode
}) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold tracking-tight">Incidents</h1>
          {status}
        </div>
        <p className="text-sm text-muted-foreground">
          Search, filter and open your organization&apos;s incidents.
        </p>
      </div>
      {action}
    </header>
  )
}

export function IncidentListFallback() {
  return (
    <div className="flex flex-col gap-4">
      <ListHeader />
      <IncidentTable
        caption="Incidents"
        incidents={undefined}
        serviceNames={undefined}
      />
    </div>
  )
}

export function IncidentList() {
  const { user } = useSession()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const filters = parseFilters(searchParams)
  const apiQuery = toApiQuery(filters, user.id).toString()

  const page = useResource(apiQuery, () =>
    listIncidents(new URLSearchParams(apiQuery))
  )
  const services = useResource("services", listServices)
  const live = useLiveIncidentList(page.reload)

  const serviceNames = useMemo(
    () =>
      services.data &&
      new Map(services.data.map((service) => [service.id, service.name])),
    [services.data]
  )

  function hrefWith(changes: Record<string, string | undefined>) {
    const next = new URLSearchParams(searchParams.toString())
    // Changing a filter starts again at the first page.
    next.delete("page")
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, value)
      else next.delete(name)
    }
    const query = next.toString()
    return query ? `${pathname}?${query}` : pathname
  }

  // Replaced, not pushed: Back should leave the list, not undo one filter.
  function apply(changes: Record<string, string | undefined>) {
    window.history.replaceState(null, "", hrefWith(changes))
  }

  // The box holds what is being typed; the address bar holds what was searched.
  const searched = filters.q ?? ""
  const [search, setSearch] = useState({
    draft: searched,
    seen: searched,
    sent: searched,
  })
  if (search.seen !== searched) {
    // The address changed. Unless that is our own search arriving (more may
    // have been typed since), show what the address says.
    setSearch({
      draft: searched === search.sent ? search.draft : searched,
      seen: searched,
      sent: searched,
    })
  }

  function submitSearch(value: string) {
    setSearch((current) => ({ ...current, sent: value }))
    apply({ q: value || undefined })
  }
  // Sees the filters as they are when the pause ends, not when it began.
  const submitAfterPause = useEffectEvent(submitSearch)

  useEffect(() => {
    const value = search.draft.trim()
    if (value === search.sent) return
    const timer = window.setTimeout(
      () => submitAfterPause(value),
      SEARCH_DELAY_MS
    )
    return () => window.clearTimeout(timer)
  }, [search.draft, search.sent])

  function clearFilters() {
    setSearch({ draft: "", seen: searched, sent: "" })
    apply({
      status: undefined,
      severity: undefined,
      serviceId: undefined,
      q: undefined,
      mine: undefined,
    })
  }

  const filtered = hasActiveFilters(filters)
  const slow = useDeferredBusy(page.pending)

  // While a new filter loads, the previous rows stay on screen. An empty or
  // failed result has nothing worth keeping.
  const result =
    page.data ??
    (page.error || page.staleData?.data.length === 0
      ? undefined
      : page.staleData)
  const total = (page.data ?? page.staleData)?.pagination.total

  const serviceOptions = (services.data ?? []).map((service) => ({
    value: service.id,
    label: service.name,
  }))
  // A linked filter must show as selected even before the names arrive.
  if (filters.serviceId && !serviceNames?.has(filters.serviceId)) {
    serviceOptions.push({ value: filters.serviceId, label: "Selected service" })
  }

  let results: ReactNode
  if (page.error && !result) {
    results = (
      <ErrorState
        title="We couldn't load incidents"
        description={describeError(page.error)}
        action={<Button onClick={page.reload}>Try again</Button>}
      />
    )
  } else if (result && result.data.length === 0) {
    if (result.pagination.total > 0) {
      results = (
        <EmptyState
          variant="no-results"
          title="Nothing on this page"
          description="The list got shorter since this link was made."
          action={
            <Button asChild>
              <Link href={hrefWith({})}>Go to the first page</Link>
            </Button>
          }
        />
      )
    } else if (filtered) {
      results = (
        <EmptyState
          variant="no-results"
          icon={<SearchIcon />}
          title="No incidents match"
          description="Try a different search, or clear the filters to see everything."
          action={<Button onClick={clearFilters}>Clear filters</Button>}
        />
      )
    } else {
      results = (
        <EmptyState
          icon={<SirenIcon />}
          title="No incidents yet"
          description="When your team opens an incident it will show up here, with its severity, status and owner."
          action={canRespond(user.role) ? <NewIncidentButton /> : undefined}
        />
      )
    }
  } else {
    results = (
      <IncidentTable
        caption="Incidents"
        incidents={result?.data}
        serviceNames={serviceNames}
      />
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <ListHeader
        status={<LiveBadge state={live} />}
        action={
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              loading={slow}
              loadingLabel="Refreshing…"
              onClick={page.reload}
            >
              <RefreshCwIcon data-icon="inline-start" />
              Refresh
            </Button>
            {canRespond(user.role) ? <NewIncidentButton size="sm" /> : null}
          </div>
        }
      />

      <div className="flex flex-col gap-2">
        <form
          role="search"
          onSubmit={(event) => {
            event.preventDefault()
            submitSearch(search.draft.trim())
          }}
        >
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              name="q"
              aria-label="Search incidents by title"
              placeholder="Search by title"
              maxLength={100}
              value={search.draft}
              onChange={(event) =>
                setSearch((current) => ({
                  ...current,
                  draft: event.target.value,
                }))
              }
            />
          </InputGroup>
        </form>

        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          <FilterSelect
            label="Status"
            allLabel="All statuses"
            value={filters.status}
            options={STATUS_OPTIONS}
            onChange={(status) => apply({ status })}
          />
          <FilterSelect
            label="Severity"
            allLabel="All severities"
            value={filters.severity}
            options={SEVERITY_OPTIONS}
            onChange={(severity) => apply({ severity })}
          />
          <FilterSelect
            label="Service"
            allLabel="All services"
            value={filters.serviceId}
            options={serviceOptions}
            onChange={(serviceId) => apply({ serviceId })}
          />
          <Select
            value={filters.sortKey}
            onValueChange={(key) => {
              if (!isSortKey(key)) return
              apply(
                key === "updated"
                  ? { sort: undefined, order: undefined }
                  : { sort: SORTS[key].sort, order: SORTS[key].order }
              )
            }}
          >
            <SelectTrigger size="sm" aria-label="Sort by" className="sm:w-auto">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SORT_KEYS.map((key) => (
                <SelectItem key={key} value={key}>
                  {SORTS[key].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex min-h-8 flex-wrap items-center gap-2">
          <FilterChip
            selected={filters.mine}
            onClick={() => apply({ mine: filters.mine ? undefined : "1" })}
          >
            Assigned to me
          </FilterChip>
          {filtered ? (
            <ClearAll onClick={clearFilters}>Clear filters</ClearAll>
          ) : null}
          {total !== undefined ? (
            <ResultCount
              count={total}
              total={total}
              noun="incident"
              className="ms-auto"
            />
          ) : null}
        </div>
      </div>

      {services.error ? (
        <Banner
          variant="warning"
          action={
            <Button variant="outline" size="sm" onClick={services.reload}>
              Retry
            </Button>
          }
        >
          Service names couldn&apos;t be loaded.
        </Banner>
      ) : null}
      {page.error && result ? (
        <Banner
          variant="error"
          title="Couldn't refresh the list"
          action={
            <Button variant="outline" size="sm" onClick={page.reload}>
              Retry
            </Button>
          }
        >
          {describeError(page.error)}
        </Banner>
      ) : null}

      <div aria-busy={page.pending}>{results}</div>

      {result && result.data.length > 0 && result.pagination.pages > 1 ? (
        <Pagination
          label="Incident pages"
          page={filters.page}
          pageCount={result.pagination.pages}
          as={Link}
          hrefFor={(number) =>
            hrefWith({ page: number > 1 ? String(number) : undefined })
          }
        />
      ) : null}
    </div>
  )
}
