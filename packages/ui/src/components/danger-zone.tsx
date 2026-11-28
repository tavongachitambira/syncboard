"use client"

import * as React from "react"
import { TrashIcon } from "lucide-react"

import { cn } from "@workspace/ui/lib/utils"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@workspace/ui/components/alert-dialog"
import { Button } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"

/*
 * Destructive Actions.
 *  - Location is friction: deletion lives in a bordered, labelled DangerZone at the bottom of
 *    the page, never in a toolbar next to Save.
 *  - Red is for destruction only (this card, its buttons, the final confirm). Logout, badges
 *    and alerts stay out of it so delete never looks routine.
 *  - The button names verb + object ("Delete project") and its partner names what is kept
 *    ("Keep project"): the label carries the warning, not a generic "Are you sure?".
 *  - Reversible-with-undo actions use HoldToConfirm or the undo toast; only genuinely
 *    irreversible ones (organization deletion, OWNER transfer) get TypeToConfirmDialog.
 *  - Irreversible deletes should be a grace period, not a purge: say how long it can be
 *    restored (`gracePeriod="14 days"`).
 *  - The destructive button never sits where the confirm button normally sits: in the dialog
 *    the safe action takes the primary position (see AlertDialog tone="destructive").
 */

function DangerZone({
  title = "Danger zone",
  description,
  children,
  className,
}: {
  title?: string
  description?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  const id = React.useId()
  return (
    <section
      aria-labelledby={id}
      data-slot="danger-zone"
      className={cn("rounded-card border border-destructive/40 bg-card", className)}
    >
      <header className="border-b border-destructive/25 px-4 py-3">
        <h2 id={id} className="text-sm font-semibold text-destructive">
          {title}
        </h2>
        {description ? (
          <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>
        ) : null}
      </header>
      <div className="divide-y divide-border">{children}</div>
    </section>
  )
}

function DangerZoneItem({
  title,
  description,
  action,
  className,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  /** The button, e.g. a HoldToConfirmButton or a destructive Button that opens a dialog. */
  action: React.ReactNode
  className?: string
}) {
  return (
    <div
      data-slot="danger-zone-item"
      className={cn(
        "flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between",
        className
      )}
    >
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      <div className="shrink-0">{action}</div>
    </div>
  )
}

/* ------------------------------------------------------------------ */

const RING = 2 * Math.PI * 7

/**
 * Press and HOLD to confirm (~300ms by default): a ring fills while you hold and letting go
 * early cancels. Use it for destructive actions that can be undone or are cheap to redo,
 * instead of a modal. Raise `holdMs` (600-1000) for heavier ones.
 *  - Pointer, touch and keyboard (hold Space or Enter) all work.
 *  - A plain tap does nothing destructive: it flashes "Hold to confirm".
 *  - Holding is impossible for some people and assistive tech activates with a plain click,
 *    so a click with no hold calls `onFallback` when given (open a TypeToConfirmDialog or
 *    an AlertDialog there) instead of the hint.
 */
function HoldToConfirmButton({
  children,
  onConfirm,
  onFallback,
  holdMs = 300,
  hint = "Hold to confirm",
  icon,
  className,
  loading,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "onClick" | "onPointerDown" | "onKeyDown"> & {
  onConfirm: () => void
  onFallback?: () => void
  holdMs?: number
  hint?: string
  icon?: React.ReactNode
}) {
  const buttonRef = React.useRef<HTMLButtonElement>(null)
  const frame = React.useRef(0)
  const startedAt = React.useRef(0)
  const done = React.useRef(false)
  const hintTimer = React.useRef(0)
  const [holding, setHolding] = React.useState(false)
  const [hinted, setHinted] = React.useState(false)
  const descriptionId = React.useId()
  const unavailable = props["aria-disabled"] === true || props["aria-disabled"] === "true" || loading

  function progress(value: number) {
    buttonRef.current?.style.setProperty("--hold", String(value))
  }

  function flashHint() {
    setHinted(true)
    window.clearTimeout(hintTimer.current)
    hintTimer.current = window.setTimeout(() => setHinted(false), 1800)
  }

  function release() {
    cancelAnimationFrame(frame.current)
    if (!holding) return
    setHolding(false)
    if (!done.current) {
      progress(0)
      flashHint()
    }
  }

  function start() {
    if (unavailable || holding) return
    done.current = false
    startedAt.current = performance.now()
    setHolding(true)
    setHinted(false)
    const tick = (now: number) => {
      const value = Math.min(1, (now - startedAt.current) / holdMs)
      progress(value)
      if (value >= 1) {
        done.current = true
        setHolding(false)
        onConfirm()
        window.setTimeout(() => progress(0), 500)
        return
      }
      frame.current = requestAnimationFrame(tick)
    }
    frame.current = requestAnimationFrame(tick)
  }

  return (
    <span className="relative inline-flex">
      <Button
        ref={buttonRef}
        variant="destructive"
        loading={loading}
        data-holding={holding ? "true" : "false"}
        aria-describedby={descriptionId}
        onPointerDown={(event) => {
          if (event.pointerType === "mouse" && event.button !== 0) return
          start()
        }}
        onPointerUp={release}
        onPointerLeave={release}
        onPointerCancel={release}
        onKeyDown={(event) => {
          if (event.key !== " " && event.key !== "Enter") return
          event.preventDefault()
          if (!event.repeat) start()
        }}
        onKeyUp={(event) => {
          if (event.key !== " " && event.key !== "Enter") return
          event.preventDefault()
          release()
        }}
        onClick={(event) => {
          // A click with no pointer behind it is assistive tech activating the button.
          if (event.detail === 0 && !done.current) {
            if (onFallback) onFallback()
            else flashHint()
          }
        }}
        className={cn("touch-none", className)}
        {...props}
      >
        <span aria-hidden="true" className="relative grid size-5 place-items-center">
          <svg viewBox="0 0 20 20" className="absolute inset-0 -rotate-90">
            <circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" strokeWidth="1.5" className="opacity-25" />
            <circle
              cx="10"
              cy="10"
              r="7"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeDasharray={RING}
              style={{ strokeDashoffset: `calc(${RING} * (1 - var(--hold, 0)))` }}
              className="transition-[stroke-dashoffset] duration-150 group-data-[holding=true]/button:transition-none"
            />
          </svg>
          {icon ?? <TrashIcon className="size-3" />}
        </span>
        {children}
      </Button>
      <span id={descriptionId} className="sr-only">
        Press and hold to confirm. With a keyboard, hold Space or Enter.
      </span>
      {hinted ? (
        <span
          role="status"
          className="pointer-events-none absolute end-0 bottom-full mb-1.5 rounded-tooltip bg-foreground px-2 py-1 text-xs whitespace-nowrap text-background shadow-overlay"
        >
          {hint}
        </span>
      ) : null}
    </span>
  )
}

/* ------------------------------------------------------------------ */

/**
 * For irreversible actions: the person types the resource's exact name. The confirm button
 * stays focusable (aria-disabled, never `disabled`) with the reason written beside it, and
 * turns solid red only once the name matches: the final, confirmed step. The safe action
 * ("Keep project") holds the primary position.
 */
function TypeToConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmText,
  actionLabel,
  keepLabel,
  gracePeriod,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Verb + object: "Delete project". */
  title: string
  description: React.ReactNode
  /** What must be typed, exactly (case-sensitive). */
  confirmText: string
  /** The destructive button; defaults to the title. */
  actionLabel?: string
  /** The safe button: "Keep project". */
  keepLabel: string
  /** "14 days": how long it can be restored before it is gone for good. */
  gracePeriod?: string
  /** Reject with an Error to keep the dialog open and show why. */
  onConfirm: () => Promise<unknown> | void
}) {
  const [typed, setTyped] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const inputId = React.useId()
  const hintId = React.useId()
  const matches = typed === confirmText
  const label = actionLabel ?? title

  async function confirm() {
    if (!matches || busy) return
    setBusy(true)
    setError(null)
    try {
      await onConfirm()
      onOpenChange(false)
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : "Something went wrong. Nothing was changed."
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return
        if (!next) {
          setTyped("")
          setError(null)
        }
        onOpenChange(next)
      }}
    >
      <AlertDialogContent tone="destructive">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {gracePeriod ? (
          <p className="text-sm text-muted-foreground">
            You can restore it for {gracePeriod}. After that it is gone for good.
          </p>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={inputId} className="text-sm">
            Type{" "}
            <code className="rounded-sm bg-secondary px-1 py-0.5 font-mono text-xs font-medium select-all">
              {confirmText}
            </code>{" "}
            to confirm
          </label>
          <Input
            id={inputId}
            value={typed}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-describedby={hintId}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void confirm()
              }
            }}
          />
          <p id={hintId} className="text-xs text-muted-foreground">
            {matches ? "The name matches." : `${label} unlocks when the name matches exactly.`}
          </p>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-foreground">
            {error}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogAction
            variant={matches ? "destructive-solid" : "destructive"}
            aria-disabled={!matches || undefined}
            loading={busy}
            onClick={(event) => {
              event.preventDefault()
              void confirm()
            }}
          >
            {label}
          </AlertDialogAction>
          <AlertDialogCancel>{keepLabel}</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export { DangerZone, DangerZoneItem, HoldToConfirmButton, TypeToConfirmDialog }
