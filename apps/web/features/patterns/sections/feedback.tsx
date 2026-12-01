"use client"

import { useState } from "react"
import { CircleCheckIcon, InboxIcon, LinkIcon, SearchXIcon, TrashIcon } from "lucide-react"

import { Badge } from "@components/badge"
import { Banner } from "@components/banner"
import { Button } from "@components/button"
import { EmptyState } from "@components/empty-state"
import { ErrorState } from "@components/error-state"
import { Progress } from "@components/progress"
import { Skeleton, SkeletonRow, SkeletonText } from "@components/skeleton"
import { Spinner } from "@components/spinner"
import { toast, undoToast } from "@components/sonner"
import { DisabledReason, Tip } from "@components/tooltip"
import { DemoLabel, DemoRow, PatternBlock, PatternGroup } from "../pattern-block"

function BannerDemo() {
  const [dismissed, setDismissed] = useState(false)
  return (
    <div className="flex flex-col gap-2">
      <Banner variant="info" title="Scheduled maintenance">
        Saturday 02:00 to 02:30 UTC. Incidents stay readable throughout.
      </Banner>
      <Banner variant="success" title="Postmortem published">
        INC-248 now has a public summary.
      </Banner>
      <Banner
        variant="warning"
        title="Reconnecting"
        action={
          <Button size="sm" variant="outline">
            Retry now
          </Button>
        }
      >
        Edits are saved on this device and will sync when you are back online.
      </Banner>
      {dismissed ? (
        <DemoRow>
          <DemoLabel>Dismissed.</DemoLabel>
          <Button size="sm" variant="outline" onClick={() => setDismissed(false)}>
            Show again
          </Button>
        </DemoRow>
      ) : (
        <Banner
          variant="error"
          title="We couldn't save your changes"
          action={
            <Button size="sm" variant="outline">
              Try again
            </Button>
          }
          onDismiss={() => setDismissed(true)}
        >
          Your edits are still here. Check your connection and try again.
        </Banner>
      )}
    </div>
  )
}

function ProgressDemo() {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <DemoLabel>Determinate: 64%</DemoLabel>
        <Progress value={64} aria-label="Import progress" />
      </div>
      <div className="flex flex-col gap-1">
        <DemoLabel>Indeterminate: we cannot know how long</DemoLabel>
        <Progress aria-label="Working" />
      </div>
      <DemoRow>
        <Spinner label="Loading" />
        <Spinner className="size-5" label="Loading larger" />
        <DemoLabel>Delayed spinner only appears after 300ms, so fast loads never flash.</DemoLabel>
        <Spinner delayed label="Loading after a delay" />
      </DemoRow>
      <DemoRow>
        <Button loading loadingLabel="Saving…">
          Save changes
        </Button>
        <Button variant="outline" loading loadingLabel="Exporting…">
          Export
        </Button>
      </DemoRow>
    </div>
  )
}

export function Feedback() {
  return (
    <PatternGroup
      id="feedback"
      title="Feedback"
      description="What the system tells the person: loading, empty, failed, done."
    >
      <PatternBlock
        id="banners"
        title="Banners"
        note="Four tones, each with a glyph so tone never depends on colour. Errors always carry an exit."
      >
        <BannerDemo />
      </PatternBlock>

      <PatternBlock
        id="skeletons"
        title="Skeletons and loading"
        note="Skeletons keep the real row height, so nothing jumps when the content lands. Shimmer is one slow sweep and stops under reduced motion."
      >
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1">
            <DemoLabel>List rows</DemoLabel>
            <SkeletonRow />
            <SkeletonRow />
            <SkeletonRow />
          </div>
          <div className="flex flex-col gap-3">
            <DemoLabel>Text and a card</DemoLabel>
            <Skeleton className="h-5 w-40" />
            <SkeletonText lines={3} />
            <Skeleton className="h-20 w-full" />
          </div>
        </div>
        <ProgressDemo />
      </PatternBlock>

      <PatternBlock
        id="empty-states"
        title="Empty states"
        note="Three situations, three different jobs: onboard, recover from a filter, reassure."
      >
        <div className="grid gap-4 md:grid-cols-3">
          <EmptyState
            variant="first-use"
            icon={<InboxIcon />}
            title="No incidents yet"
            description="Open the first one to see severity, status and owner in one place."
            action={<Button>Create incident</Button>}
          />
          <EmptyState
            variant="no-results"
            icon={<SearchXIcon />}
            title="Nothing matches those filters"
            description="Try a different status, or clear the filters to see everything."
            action={<Button variant="outline">Clear filters</Button>}
          />
          <EmptyState
            variant="all-clear"
            icon={<CircleCheckIcon />}
            title="All clear"
            description="Nothing needs your attention right now."
          />
        </div>
      </PatternBlock>

      <PatternBlock
        id="error-states"
        title="Error states"
        note="Say what happened in plain words, what to do about it, and give a reference support can look up."
      >
        <ErrorState
          title="We couldn't load this incident"
          description="Check your connection and try again. If it keeps happening, send us the reference below."
          action={<Button>Try again</Button>}
          secondaryAction={<Button variant="outline">Back to overview</Button>}
          reference="req_8f3a1c27"
        />
      </PatternBlock>

      <PatternBlock
        id="badges-tooltips"
        title="Badges, tooltips and disabled reasons"
        note="Tooltips name icon-only buttons. A disabled action stays focusable and says why."
      >
        <DemoRow>
          <Badge>Default</Badge>
          <Badge variant="outline">Outline</Badge>
          <Badge variant="brand">Current</Badge>
          <Badge variant="success">Healthy</Badge>
          <Badge variant="warning">Degraded</Badge>
          <Badge variant="destructive">Down</Badge>
        </DemoRow>
        <DemoRow>
          <Tip label="Copy link">
            <Button variant="outline" size="icon" aria-label="Copy link">
              <LinkIcon />
            </Button>
          </Tip>
          <DisabledReason reason="Only owners can delete incidents.">
            <Button variant="outline" aria-disabled="true">
              <TrashIcon />
              Delete
            </Button>
          </DisabledReason>
        </DemoRow>
      </PatternBlock>

      <PatternBlock
        id="toasts"
        title="Toasts"
        note="Short, specific, and stacked bottom-end. Success fades quickly; errors stay until dismissed. Undo gets a visible countdown."
      >
        <DemoRow>
          <Button variant="outline" onClick={() => toast.success("Incident resolved")}>
            Success
          </Button>
          <Button variant="outline" onClick={() => toast.info("Copied link to INC-248")}>
            Info
          </Button>
          <Button
            variant="outline"
            onClick={() => toast.warning("You're offline. Edits will sync later.")}
          >
            Warning
          </Button>
          <Button
            variant="outline"
            onClick={() => toast.error("Couldn't save. Your edits are still here.")}
          >
            Error
          </Button>
          <Button
            variant="outline"
            onClick={() =>
              undoToast({
                message: "Incident archived",
                onUndo: () => void toast.info("Restored"),
              })
            }
          >
            Undo
          </Button>
        </DemoRow>
      </PatternBlock>
    </PatternGroup>
  )
}
