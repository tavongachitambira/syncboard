"use client"

import { useMemo, type ReactNode } from "react"
import Link from "next/link"
import { CircleCheckIcon, RefreshCwIcon, SirenIcon } from "lucide-react"
import type { DashboardResponse } from "@workspace/shared"

import { Banner } from "@components/banner"
import { Button } from "@components/button"
import { EmptyState } from "@components/empty-state"
import { ErrorState } from "@components/error-state"
import { useDeferredBusy } from "@workspace/ui/hooks/use-deferred-busy"
import { useSession } from "@/features/dashboard/session"
import { useResource } from "@/hooks/use-resource"
import { getDashboard } from "./api"
import { describeError } from "./format"
import { IncidentTable } from "./incident-table"
import { LiveBadge } from "./live-badge"
import { NewIncidentButton } from "./new-incident-button"
import { canRespond } from "./permissions"
import { useLiveIncidentList } from "./use-live-incident-list"

// "12 active, 2 critical". The counters are kept up to date by events and can
// trail the list by a moment, so they never say less than what is shown.
function summarise({ activeIncidents, stats }: DashboardResponse): string {
  const shown = activeIncidents ?? []
  const active = Math.max(stats?.active ?? 0, shown.length)
  const critical = Math.max(
    stats?.activeBySeverity.CRITICAL ?? 0,
    shown.filter((incident) => incident.severity === "CRITICAL").length
  )
  const counts = critical
    ? `${active} active, ${critical} critical`
    : `${active} active`
  return active > shown.length
    ? `${counts}. Showing the ${shown.length} most recently updated.`
    : `${counts}.`
}

export function ActiveIncidents() {
  const { user } = useSession()
  const dashboard = useResource("dashboard", getDashboard)
  const refreshing = useDeferredBusy(dashboard.pending)
  const data = dashboard.data
  const live = useLiveIncidentList(dashboard.reload)

  const serviceNames = useMemo(
    () =>
      data?.services
        ? new Map(data.services.map((service) => [service.id, service.name]))
        : undefined,
    [data]
  )

  const tryAgain = <Button onClick={dashboard.reload}>Try again</Button>
  const viewAll = (
    <Button asChild variant="outline">
      <Link href="/dashboard/incidents">View all incidents</Link>
    </Button>
  )

  let content: ReactNode
  if (!data && dashboard.error) {
    content = (
      <ErrorState
        title="We couldn't load your incidents"
        description={describeError(dashboard.error)}
        action={tryAgain}
      />
    )
  } else if (data && data.activeIncidents === null) {
    // The dashboard answers with what it could load; this part is missing.
    content = (
      <ErrorState
        title="We couldn't load your incidents"
        description="Part of the dashboard is unavailable right now."
        action={tryAgain}
        secondaryAction={viewAll}
      />
    )
  } else if (data && data.activeIncidents?.length === 0) {
    content =
      data.stats?.total === 0 ? (
        <EmptyState
          icon={<SirenIcon />}
          title="No incidents yet"
          description="When your team opens an incident it will show up here, with its severity, status and owner. Nothing needs your attention right now."
          action={canRespond(user.role) ? <NewIncidentButton /> : undefined}
        />
      ) : (
        <EmptyState
          variant="all-clear"
          icon={<CircleCheckIcon />}
          title="All clear"
          description="No incidents are open right now."
          action={viewAll}
        />
      )
  } else {
    content = (
      <>
        {data ? (
          <p className="text-sm text-muted-foreground">{summarise(data)}</p>
        ) : null}
        <IncidentTable
          caption="Active incidents"
          incidents={data?.activeIncidents ?? undefined}
          serviceNames={serviceNames}
        />
        {data ? <div className="self-start">{viewAll}</div> : null}
      </>
    )
  }

  return (
    <section
      aria-labelledby="active-incidents"
      aria-busy={dashboard.pending}
      className="flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h2 id="active-incidents" className="text-base font-semibold">
            Active incidents
          </h2>
          <LiveBadge state={live} />
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            loading={refreshing}
            loadingLabel="Refreshing…"
            onClick={dashboard.reload}
          >
            <RefreshCwIcon data-icon="inline-start" />
            Refresh
          </Button>
          {canRespond(user.role) ? <NewIncidentButton size="sm" /> : null}
        </div>
      </div>
      {dashboard.error && data ? (
        <Banner variant="error" title="Couldn't refresh">
          {describeError(dashboard.error)} What you see may be out of date.
        </Banner>
      ) : null}
      {content}
    </section>
  )
}
