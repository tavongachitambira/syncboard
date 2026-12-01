"use client"

import { useEffect, useRef, useState } from "react"
import { ArchiveIcon, PinIcon } from "lucide-react"
import { useAutosave, type AutosaveStatus } from "@workspace/ui/hooks/use-autosave"
import { useOptimisticValue } from "@workspace/ui/hooks/use-optimistic-value"
import { applyMove } from "@workspace/ui/lib/reorder"

import { Button } from "@components/button"
import {
  DangerZone,
  DangerZoneItem,
  HoldToConfirmButton,
  TypeToConfirmDialog,
} from "@components/danger-zone"
import { DragHandle, DragItem, DragRoot, DropZone } from "@components/drag"
import { InlineEdit } from "@components/inline-edit"
import { OpStateIndicator, OptimisticRow } from "@components/optimistic"
import {
  CursorLayer,
  FollowBanner,
  LockOutline,
  PresenceStack,
  SyncPulse,
  TypingIndicator,
  type CursorData,
} from "@components/presence"
import { SaveStatus } from "@components/save-status"
import { toast } from "@components/sonner"
import { StatusBadge } from "@components/status"
import { SwipeRow } from "@components/swipe-row"
import { SwitchField } from "@components/switch"
import { Textarea } from "@components/textarea"
import { DemoLabel, DemoRow, PatternBlock, PatternGroup } from "../pattern-block"

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))

const PEOPLE = [
  { id: "u1", name: "Priya Nair" },
  { id: "u2", name: "Tomás Ruiz" },
  { id: "u3", name: "Amara Okafor" },
  { id: "u4", name: "Jun Park" },
  { id: "u5", name: "Sofia Marin" },
] as const

const SAVE_STATES: readonly AutosaveStatus[] = [
  "idle",
  "typing",
  "saving",
  "saved",
  "offline",
  "error",
  "conflict",
]

function AutosaveDemo() {
  const [note, setNote] = useState("")
  const autosave = useAutosave({
    value: note,
    save: async () => {
      await wait(700)
    },
    delay: 900,
  })
  return (
    <div className="flex flex-col gap-2">
      <Textarea
        aria-label="Incident notes"
        placeholder="Type here: it saves itself a moment after you stop."
        rows={3}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      <SaveStatus
        status={autosave.status}
        pending={autosave.pending}
        lastSavedAt={autosave.lastSavedAt}
        otherTab={autosave.otherTab}
        onRetry={autosave.retry}
      />
    </div>
  )
}

function InlineEditDemo() {
  const [title, setTitle] = useState("Checkout latency spike")
  const [summary, setSummary] = useState("Payments p95 doubled after the 14:10 deploy.")
  return (
    <div className="flex max-w-xl flex-col gap-3">
      <InlineEdit
        label="Incident title"
        value={title}
        onSave={async (next) => {
          await wait(600)
          setTitle(next)
        }}
        validate={(next) => (next.trim() === "" ? "A title can't be empty." : undefined)}
        textClassName="text-base font-medium"
      />
      <InlineEdit
        label="Summary"
        value={summary}
        mode="explicit"
        multiline
        onSave={async (next) => {
          await wait(600)
          setSummary(next)
        }}
      />
    </div>
  )
}

function OptimisticDemo() {
  const [fail, setFail] = useState(false)
  const status = useOptimisticValue<"OPEN" | "RESOLVED">(
    "OPEN",
    async () => {
      await wait(900)
      if (fail) throw new Error("Network error")
    },
    { onRollback: () => toast.error("Couldn't update the status. It's back to what it was.") }
  )
  return (
    <div className="flex flex-col gap-3">
      <OptimisticRow
        state={status.state}
        error={status.error}
        onRetry={() => void status.retry()}
        onDiscard={status.discard}
      >
        <div className="flex items-center gap-3 rounded-card border border-border bg-background p-2">
          <StatusBadge status={status.value} />
          <Button
            size="sm"
            variant="outline"
            onClick={() => void status.set(status.value === "OPEN" ? "RESOLVED" : "OPEN")}
          >
            {status.value === "OPEN" ? "Resolve" : "Reopen"}
          </Button>
        </div>
      </OptimisticRow>
      <SwitchField
        label="Make the next update fail"
        description="The row shows Failed, with Retry and Discard."
        checked={fail}
        onCheckedChange={setFail}
      />
      <DemoRow className="gap-6">
        {(["PENDING", "CONFIRMED", "FAILED"] as const).map((state) => (
          <span key={state} className="inline-flex items-center gap-2 text-xs text-muted-foreground">
            <OpStateIndicator state={state} />
            {state.charAt(0) + state.slice(1).toLowerCase()}
          </span>
        ))}
      </DemoRow>
    </div>
  )
}

const TITLES: Record<string, string> = {
  "INC-251": "Login redirect loop",
  "INC-250": "Slow exports",
  "INC-248": "Checkout latency spike",
  "INC-247": "Webhook retries failing",
  "INC-244": "Replica lag in EU",
}

const COLUMNS = [
  { id: "triage", label: "Triage" },
  { id: "active", label: "In progress" },
  { id: "done", label: "Done" },
] as const

function CursorsDemo() {
  const area = useRef<HTMLDivElement>(null)
  const [cursors, setCursors] = useState<CursorData[]>([])
  const [following, setFollowing] = useState(false)

  useEffect(() => {
    const started = Date.now()
    const timer = window.setInterval(() => {
      const box = area.current?.getBoundingClientRect()
      if (!box) return
      const t = (Date.now() - started) / 1000
      const now = Date.now()
      setCursors([
        {
          id: "u2",
          name: "Tomás Ruiz",
          x: box.width * (0.5 + 0.35 * Math.sin(t * 0.8)),
          y: box.height * (0.5 + 0.3 * Math.cos(t * 1.1)),
          updatedAt: now,
        },
        {
          id: "u3",
          name: "Amara Okafor",
          x: box.width * (0.5 + 0.3 * Math.cos(t * 0.6)),
          y: box.height * (0.5 + 0.35 * Math.sin(t * 0.9 + 1)),
          updatedAt: now,
        },
        // Stopped moving when the page loaded, so it fades to idle after a few seconds.
        { id: "u4", name: "Jun Park", x: box.width * 0.18, y: box.height * 0.78, updatedAt: started },
      ])
    }, 100)
    return () => window.clearInterval(timer)
  }, [])

  return (
    <div className="flex flex-col gap-3">
      {following ? (
        <FollowBanner person={PEOPLE[1]} onStop={() => setFollowing(false)} />
      ) : (
        <DemoRow>
          <Button size="sm" variant="outline" onClick={() => setFollowing(true)}>
            Follow Tomás
          </Button>
          <DemoLabel>Shows a banner with a visible way to stop.</DemoLabel>
        </DemoRow>
      )}
      <div
        ref={area}
        className="relative h-52 overflow-hidden rounded-card border border-border bg-background p-3 text-sm text-muted-foreground"
      >
        Simulated collaborators drift across this canvas. Each cursor carries a name label;
        a cursor that stops moving fades out.
        <CursorLayer cursors={cursors} />
      </div>
    </div>
  )
}

function BoardDemo() {
  const [columns, setColumns] = useState<Record<string, string[]>>({
    triage: ["INC-251", "INC-250"],
    active: ["INC-248", "INC-247"],
    done: ["INC-244"],
  })
  return (
    <DragRoot
      onMove={(move) => setColumns((current) => applyMove(current, move))}
      describe={(id) => TITLES[id] ?? id}
      containerLabel={(id) => COLUMNS.find((column) => column.id === id)?.label ?? id}
    >
      <div className="grid gap-3 md:grid-cols-3">
        {COLUMNS.map((column) => (
          <div key={column.id} className="flex flex-col gap-2">
            <h4 className="text-sm font-medium">{column.label}</h4>
            <DropZone
              id={column.id}
              className="flex min-h-24 flex-col gap-2 rounded-card border border-dashed border-border-strong bg-background p-2"
            >
              {(columns[column.id] ?? []).map((id, index) => (
                <DragItem
                  key={id}
                  id={id}
                  container={column.id}
                  index={index}
                  className="flex items-center gap-2 rounded-card border border-border bg-card p-2 text-sm"
                >
                  <DragHandle />
                  <span className="min-w-0 flex-1 truncate">{TITLES[id]}</span>
                </DragItem>
              ))}
            </DropZone>
          </div>
        ))}
      </div>
    </DragRoot>
  )
}

function DangerDemo() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <DangerZone title="Danger zone" description="These affect everyone in the organization.">
        <DangerZoneItem
          title="Archive resolved incidents"
          description="They stay searchable. Press and hold the button to confirm."
          action={
            <HoldToConfirmButton
              variant="destructive"
              hint="Hold to archive"
              onConfirm={() => toast.success("Resolved incidents archived")}
            >
              Archive resolved
            </HoldToConfirmButton>
          }
        />
        <DangerZoneItem
          title="Delete this workspace"
          description="You will be asked to type its name first."
          action={
            <Button variant="destructive" onClick={() => setOpen(true)}>
              Delete workspace
            </Button>
          }
        />
      </DangerZone>
      <TypeToConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Delete acme-eng?"
        description="This removes every incident, timeline and postmortem in the workspace."
        confirmText="acme-eng"
        actionLabel="Delete workspace"
        keepLabel="Keep workspace"
        gracePeriod="30 days"
        onConfirm={async () => {
          await wait(800)
          toast.success("Workspace scheduled for deletion")
        }}
      />
    </>
  )
}

export function Collaboration() {
  return (
    <PatternGroup
      id="collaboration"
      title="Collaboration"
      description="Who is here, what is happening, and what has really been saved."
    >
      <PatternBlock
        id="presence"
        title="Presence, sync and locks"
        note="People are shown with initials and names, never colour alone. The sync dot always has a word beside it; a locked field says who holds it."
      >
        <DemoRow className="gap-6">
          <PresenceStack people={PEOPLE} selfId="u1" max={3} label="People viewing INC-248" />
          <SyncPulse state="live" />
          <SyncPulse state="syncing" />
          <SyncPulse state="reconnecting" />
          <SyncPulse state="offline" />
        </DemoRow>
        <DemoRow className="gap-6">
          <TypingIndicator names={["Priya"]} />
          <TypingIndicator names={["Priya", "Jun"]} />
          <TypingIndicator names={["Priya", "Jun", "Sofia"]} />
        </DemoRow>
        <LockOutline lockedBy={{ id: "u2", name: "Tomás Ruiz" }}>
          <div className="rounded-card border border-border bg-background p-3 text-sm">
            Customer impact: payments fail for roughly 4% of checkouts.
          </div>
        </LockOutline>
      </PatternBlock>

      <PatternBlock
        id="live-cursors"
        title="Live cursors"
        note="Cursors glide between updates instead of jumping, are labelled by name, and fade when idle. Presence is also on screen as avatars, so cursors are never the only signal."
      >
        <CursorsDemo />
      </PatternBlock>

      <PatternBlock
        id="save-status"
        title="Autosave status"
        note="Seven honest states. Saved is only shown once the server has confirmed it."
      >
        <DemoRow className="gap-x-6 gap-y-2">
          {SAVE_STATES.map((status) => (
            <SaveStatus
              key={status}
              status={status}
              pending={status === "offline" ? 3 : 0}
              lastSavedAt={status === "saved" || status === "idle" ? new Date() : null}
              onRetry={() => {}}
              onReload={() => {}}
            />
          ))}
        </DemoRow>
        <AutosaveDemo />
      </PatternBlock>

      <PatternBlock
        id="inline-edit"
        title="Inline edit"
        note="Click to edit, Enter saves, Escape cancels, blur saves. The explicit mode adds Save and Cancel buttons."
      >
        <InlineEditDemo />
      </PatternBlock>

      <PatternBlock
        id="optimistic"
        title="Optimistic updates"
        note="The change shows at once, marked pending. If the server says no, it rolls back and tells you."
      >
        <OptimisticDemo />
      </PatternBlock>

      <PatternBlock
        id="drag"
        title="Drag and drop"
        note="Pointer drag, or focus a handle and press Space, move with arrows, Space again. Every move can be undone from the toast and is announced."
      >
        <BoardDemo />
      </PatternBlock>

      <PatternBlock
        id="swipe"
        title="Swipe actions"
        note="On touch, drag a row sideways to reveal actions; a long swipe commits the one with an undo. Elsewhere the same actions live in the row menu."
      >
        <SwipeRow
          peek
          startActions={[
            {
              id: "pin",
              label: "Pin",
              icon: <PinIcon />,
              onSelect: () => void toast.info("Pinned INC-248"),
            },
          ]}
          endActions={[
            {
              id: "archive",
              label: "Archive",
              icon: <ArchiveIcon />,
              tone: "destructive",
              fullSwipe: true,
              onSelect: () => void toast.info("Archived INC-248"),
              undo: () => void toast.info("Restored INC-248"),
              undoMessage: "INC-248 archived",
            },
          ]}
        >
          <div className="flex h-11 items-center gap-3 bg-card px-3 text-sm">
            <span className="font-mono text-xs text-muted-foreground">INC-248</span>
            Checkout latency spike
          </div>
        </SwipeRow>
        <DemoLabel>Drag the row left or right with a finger or the mouse.</DemoLabel>
      </PatternBlock>

      <PatternBlock
        id="danger-zone"
        title="Danger zone"
        note="Irreversible actions are fenced off and take more effort than the safe ones: a held press, or typing the name."
      >
        <DangerDemo />
      </PatternBlock>
    </PatternGroup>
  )
}
