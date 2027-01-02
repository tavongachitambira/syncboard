"use client"

import { useRef, useState, type ReactNode } from "react"
import Link from "next/link"
import { ArrowLeftIcon, RefreshCwIcon } from "lucide-react"
import { ErrorCode, type IncidentResponse } from "@workspace/shared"

import { Banner } from "@components/banner"
import { Button } from "@components/button"
import { Card, CardContent, CardHeader } from "@components/card"
import { ErrorState } from "@components/error-state"
import { SyncPulse } from "@components/presence"
import { Skeleton, SkeletonText } from "@components/skeleton"
import { toast } from "@components/sonner"
import { SeverityBadge, StatusBadge } from "@components/status"
import { useDeferredBusy } from "@workspace/ui/hooks/use-deferred-busy"
import { useSession } from "@/features/dashboard/session"
import { useResource } from "@/hooks/use-resource"
import { useReveal } from "@/hooks/use-reveal"
import { ApiError } from "@/lib/api"
import type { LiveState } from "@/lib/realtime"
import { ActivityTimeline } from "./activity-timeline"
import {
  expectChanges,
  getIncident,
  listActivities,
  listComments,
  listServices,
} from "./api"
import { describeError, formatDateTime } from "./format"
import { IncidentActions } from "./incident-actions"
import { IncidentAssignees } from "./incident-assignees"
import { IncidentComments } from "./incident-comments"
import { IncidentTitle } from "./incident-title"
import { canRespond } from "./permissions"
import { useAnnounceOthers } from "./use-announce-others"
import { useLiveIncident } from "./use-live-incident"

type Notice = { variant: "warning" | "error"; title: string; message: string }

// What to say when a change was refused or lost, and whether the incident on
// screen is now out of date.
function explainFailure(error: unknown): {
  notice: Notice
  outdated: boolean
} {
  const code = error instanceof ApiError ? error.code : undefined

  if (code === ErrorCode.CONFLICT) {
    return {
      outdated: true,
      notice: {
        variant: "warning",
        title: "This incident changed while you were looking at it",
        message:
          "Your change wasn't saved. The latest version is shown now; make the change again if it's still needed.",
      },
    }
  }
  if (code === ErrorCode.INCIDENT_ALREADY_RESOLVED) {
    return {
      outdated: true,
      notice: {
        variant: "warning",
        title: "This incident is already resolved",
        message: "Your change wasn't saved.",
      },
    }
  }
  // No answer, or the server (or a proxy in front of it) failed: the change may
  // or may not have landed, so don't claim either.
  if (!(error instanceof ApiError) || error.status >= 500) {
    return {
      outdated: true,
      notice: {
        variant: "error",
        title: "Your change may not have been saved",
        message: describeError(error),
      },
    }
  }
  return {
    outdated: false,
    notice: {
      variant: "error",
      title: "Your change wasn't saved",
      message: describeError(error),
    },
  }
}

// The indicator's own words say "Live" and "Reconnecting".
const LIVE_LABEL: Partial<Record<LiveState, string>> = {
  syncing: "Connecting",
  offline: "Live updates off",
}

function BackToList() {
  return (
    <Button asChild variant="link" className="self-start">
      <Link href="/dashboard/incidents">
        <ArrowLeftIcon />
        All incidents
      </Link>
    </Button>
  )
}

function Section({
  id,
  title,
  children,
}: {
  id: string
  title: string
  children: ReactNode
}) {
  return (
    <Card asChild size="sm">
      <section aria-labelledby={id}>
        <CardHeader>
          <h2 id={id} className="text-sm font-semibold">
            {title}
          </h2>
        </CardHeader>
        <CardContent>{children}</CardContent>
      </section>
    </Card>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-end break-words">{children}</dd>
    </div>
  )
}

function Moment({ iso }: { iso: string }) {
  return <time dateTime={iso}>{formatDateTime(iso)}</time>
}

function Details({
  incident,
  serviceName,
}: {
  incident: IncidentResponse
  serviceName: string
}) {
  return (
    <dl className="flex flex-col gap-2.5">
      <Fact label="Service">{serviceName}</Fact>
      <Fact label="Opened">
        <Moment iso={incident.createdAt} />
      </Fact>
      <Fact label="Last updated">
        <Moment iso={incident.updatedAt} />
      </Fact>
      {incident.resolvedAt ? (
        <Fact label="Resolved">
          <Moment iso={incident.resolvedAt} />
        </Fact>
      ) : null}
    </dl>
  )
}

export function IncidentDetail({ incidentId }: { incidentId: string }) {
  const { user } = useSession()
  const incident = useResource(incidentId, () => getIncident(incidentId))
  const activities = useResource(incidentId, () => listActivities(incidentId))
  const comments = useResource(incidentId, () => listComments(incidentId))
  const services = useResource("services", listServices)

  const [notice, setNotice] = useState<Notice | null>(null)
  const noticeBanner = useReveal<HTMLDivElement>(notice)
  const heading = useRef<HTMLHeadingElement>(null)
  const refreshing = useDeferredBusy(
    incident.pending || activities.pending || comments.pending
  )

  function refresh() {
    incident.reload()
    activities.reload()
    comments.reload()
    if (services.error) services.reload()
  }

  const live = useLiveIncident(incidentId, () => {
    expectChanges()
    incident.reload()
    activities.reload()
    comments.reload()
  })
  useAnnounceOthers(incidentId, activities.data, user.id)

  function onSaved(updated: IncidentResponse) {
    incident.setData(updated)
    activities.reload()
    setNotice(null)
    if (updated.status === "RESOLVED") {
      toast.success("Incident resolved")
      // The controls that had focus are gone now.
      heading.current?.focus()
    }
  }

  function onFailed(error: unknown) {
    const failure = explainFailure(error)
    setNotice(failure.notice)
    if (failure.outdated) refresh()
  }

  // A rename reports under its own field, next to what was typed.
  function onRenameFailed(error: unknown): string {
    const failure = explainFailure(error)
    const code = error instanceof ApiError ? error.code : undefined
    // Unless the incident was resolved: the field closes, so the page says it.
    setNotice(
      code === ErrorCode.INCIDENT_ALREADY_RESOLVED ? failure.notice : null
    )
    if (failure.outdated) refresh()
    return code === ErrorCode.CONFLICT
      ? "The incident changed in the meantime. Save again to use your title."
      : describeError(error)
  }

  function onAssigneeFailed(error: unknown) {
    const code = error instanceof ApiError ? error.code : undefined
    // Someone added or removed that person first.
    if (code === "ALREADY_ASSIGNED" || code === "ASSIGNMENT_NOT_FOUND") {
      setNotice({
        variant: "warning",
        title: "The assignees had already changed",
        message: "The latest list is shown now.",
      })
      refresh()
      return
    }
    onFailed(error)
    // That person has left the organization, so the list here is old too.
    if (code === ErrorCode.MEMBER_NOT_FOUND) refresh()
  }

  if (
    incident.error instanceof ApiError &&
    incident.error.code === ErrorCode.INCIDENT_NOT_FOUND
  ) {
    return (
      <ErrorState
        className="mx-auto mt-10"
        title="We can't find that incident"
        description="The link may be wrong, or it belongs to another organization."
        action={
          <Button asChild>
            <Link href="/dashboard/incidents">All incidents</Link>
          </Button>
        }
      />
    )
  }

  const data = incident.data

  if (!data) {
    return (
      <div className="flex flex-col gap-4">
        <BackToList />
        {incident.error ? (
          <ErrorState
            title="We couldn't load this incident"
            description={describeError(incident.error)}
            action={<Button onClick={refresh}>Try again</Button>}
          />
        ) : (
          <div className="flex flex-col gap-4" aria-busy="true">
            <span className="sr-only" role="status">
              Loading incident
            </span>
            <Skeleton className="h-6 w-72 max-w-full" />
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-40 w-full" />
          </div>
        )}
      </div>
    )
  }

  const serviceName =
    services.data?.find((service) => service.id === data.serviceId)?.name ?? "—"
  // A resolved incident is closed to everyone; viewers can't change any.
  const canEdit = data.status !== "RESOLVED" && canRespond(user.role)

  return (
    <div className="flex flex-col gap-4">
      <BackToList />

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 basis-72 flex-col items-start gap-1">
          <IncidentTitle
            incident={data}
            canEdit={canEdit}
            headingRef={heading}
            onSaved={onSaved}
            onFailed={onRenameFailed}
          />
          <div className="flex flex-wrap items-center gap-3">
            <SeverityBadge severity={data.severity} />
            <StatusBadge status={data.status} />
          </div>
        </div>
        <div className="flex items-center gap-3">
          <SyncPulse state={live} label={LIVE_LABEL[live]} />
          <Button
            variant="outline"
            size="sm"
            loading={refreshing}
            loadingLabel="Refreshing…"
            onClick={refresh}
          >
            <RefreshCwIcon data-icon="inline-start" />
            Refresh
          </Button>
        </div>
      </header>

      {notice ? (
        <Banner
          ref={noticeBanner}
          className="scroll-mt-20"
          variant={notice.variant}
          title={notice.title}
          onDismiss={() => setNotice(null)}
        >
          {notice.message}
        </Banner>
      ) : null}
      {incident.error ? (
        <Banner
          variant="error"
          title="Couldn't refresh this incident"
          action={
            <Button variant="outline" size="sm" onClick={refresh}>
              Retry
            </Button>
          }
        >
          {describeError(incident.error)} What you see may be out of date.
        </Banner>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <div className="flex flex-col gap-4">
          <Section id="incident-details" title="Details">
            <Details incident={data} serviceName={serviceName} />
          </Section>
          <Section id="incident-assignees" title="Assignees">
            <IncidentAssignees
              incident={data}
              userId={user.id}
              canEdit={canEdit}
              onSaved={onSaved}
              onFailed={onAssigneeFailed}
            />
          </Section>
          <Section id="incident-response" title="Response">
            {data.status === "RESOLVED" ? (
              <p className="text-muted-foreground">
                This incident is resolved. It can no longer be changed.
              </p>
            ) : !canEdit ? (
              <p className="text-muted-foreground">
                You have view-only access, so you can&apos;t change this
                incident.
              </p>
            ) : (
              <IncidentActions
                incident={data}
                onSaved={onSaved}
                onFailed={onFailed}
              />
            )}
          </Section>
        </div>

        <div className="flex flex-col gap-4">
          <Section id="incident-comments" title="Comments">
            <IncidentComments
              // Drafts belong to one incident.
              key={data.id}
              incidentId={data.id}
              comments={comments}
              viewer={user}
              onPosted={activities.reload}
            />
          </Section>
          <Section id="incident-timeline" title="Timeline">
            {activities.data ? (
              <ActivityTimeline activities={activities.data} />
            ) : activities.error ? null : (
              <div aria-busy="true">
                <span className="sr-only" role="status">
                  Loading timeline
                </span>
                <SkeletonText lines={4} />
              </div>
            )}
            {activities.error ? (
              <Banner
                variant="error"
                className={activities.data ? "mt-4" : undefined}
                action={
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={activities.reload}
                  >
                    Retry
                  </Button>
                }
              >
                Couldn&apos;t load the timeline.
              </Banner>
            ) : null}
          </Section>
        </div>
      </div>
    </div>
  )
}
