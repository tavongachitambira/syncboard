"use client"

import * as React from "react"
import { CheckIcon, TriangleAlertIcon } from "lucide-react"

import { cn } from "@workspace/ui/lib/utils"
import { Button } from "@workspace/ui/components/button"
import { Progress } from "@workspace/ui/components/progress"

/*
 * Multi-step flows (Stepper / Wizard, Zeigarnik effect, Peak-End rule).
 *  - Show where the person is and how much is left: numbered steps on wide screens, "Step 2 of
 *    4" plus a bar on narrow ones. Progress is ENDOWED: the current step already counts, so
 *    the bar is never empty on step one.
 *  - Back never loses data (values live with the caller). Steps already reached can be
 *    revisited directly; steps ahead cannot be jumped to.
 *  - Continue stays focusable (aria-disabled) while a step is incomplete and the reason is
 *    written beside it. Pressing it anyway sets `attempted` so the fields can show their errors
 *    and calls `onBlocked` so the caller can focus the first one.
 *  - Optional steps say so and can be skipped. `storageKey` remembers the position so an
 *    unfinished flow resumes where it stopped; "Save and exit" makes leaving safe.
 *  - On every step change focus moves to the step heading, so keyboard and screen-reader users
 *    land at the top of the new content instead of on a button that no longer exists.
 *  - The END is designed: StepperComplete says what was created and what to do next, and
 *    CompletionMeter keeps the unfinished remainder visible afterwards (Zeigarnik).
 */

type WizardStep = {
  id: string
  label: string
  description?: string
  optional?: boolean
  /** Rough minutes this step takes; the remaining steps sum into "About 3 min left". */
  minutes?: number
  /** Why this step cannot be left yet. Empty means it can. Evaluated on every render. */
  blockers?: () => readonly string[]
}

type WizardStatus = "editing" | "submitting" | "complete"

type WizardOptions = {
  /** Build this array on every render so `blockers` closures see the current form values. */
  steps: readonly WizardStep[]
  /** Persists position in localStorage so the flow resumes after a reload. */
  storageKey?: string
  /** Runs on the last step's Continue. Reject with an Error to stay put and show why. */
  onComplete?: () => Promise<unknown> | void
  onBlocked?: (reasons: readonly string[]) => void
}

type SavedWizard = { index?: unknown; reached?: unknown; done?: unknown }

function useWizard({ steps, storageKey, onComplete, onBlocked }: WizardOptions) {
  const [index, setIndex] = React.useState(0)
  const [reached, setReached] = React.useState(0)
  const [done, setDone] = React.useState<ReadonlySet<string>>(() => new Set())
  const [attempted, setAttempted] = React.useState(false)
  const [status, setStatus] = React.useState<WizardStatus>("editing")
  const [error, setError] = React.useState<string | null>(null)
  const latest = React.useRef({ steps, onComplete, onBlocked })
  const restored = React.useRef(false)

  React.useEffect(() => {
    latest.current = { steps, onComplete, onBlocked }
  })

  // Resume where the person stopped. Deferred a tick so the first render matches the server.
  React.useEffect(() => {
    if (!storageKey) return
    const timer = window.setTimeout(() => {
      try {
        const raw = window.localStorage.getItem(storageKey)
        if (raw) {
          const saved = JSON.parse(raw) as SavedWizard
          const list = latest.current.steps
          const max = Math.max(0, list.length - 1)
          const at = Math.min(Math.max(0, Number(saved.index) || 0), max)
          setIndex(at)
          setReached(Math.min(Math.max(at, Number(saved.reached) || 0), max))
          const ids = new Set(list.map((step) => step.id))
          setDone(
            new Set(
              Array.isArray(saved.done)
                ? saved.done.filter((id): id is string => typeof id === "string" && ids.has(id))
                : []
            )
          )
        }
      } catch {
        // Unreadable or blocked storage: start from the beginning.
      }
      restored.current = true
    }, 0)
    return () => window.clearTimeout(timer)
  }, [storageKey])

  React.useEffect(() => {
    if (!storageKey || !restored.current) return
    try {
      if (status === "complete") window.localStorage.removeItem(storageKey)
      else window.localStorage.setItem(storageKey, JSON.stringify({ index, reached, done: [...done] }))
    } catch {
      // Storage is a convenience; the flow works without it.
    }
  }, [storageKey, index, reached, done, status])

  const count = steps.length
  // At least one step is required; an empty flow is a caller bug.
  const step = steps[Math.min(index, count - 1)] as WizardStep
  const blockers = step.blockers?.() ?? []
  const isLast = index === count - 1
  const minutesLeft = steps.slice(index).reduce((sum, item) => sum + (item.minutes ?? 0), 0)

  function move(to: number) {
    setIndex(to)
    setReached((current) => Math.max(current, to))
    setAttempted(false)
  }

  function goTo(target: number) {
    if (status !== "editing") return
    const clamped = Math.min(Math.max(target, 0), reached)
    if (clamped === index) return
    setIndex(clamped)
    setAttempted(false)
  }

  async function next() {
    if (status !== "editing") return
    const reasons = step.blockers?.() ?? []
    if (reasons.length > 0) {
      setAttempted(true)
      latest.current.onBlocked?.(reasons)
      return
    }
    setDone((current) => new Set(current).add(step.id))
    if (!isLast) {
      move(index + 1)
      return
    }
    setStatus("submitting")
    setError(null)
    try {
      await latest.current.onComplete?.()
      setStatus("complete")
    } catch (caught) {
      setStatus("editing")
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : "Couldn't finish. Your answers are still here."
      )
    }
  }

  function skip() {
    if (status !== "editing" || !step.optional || isLast) return
    move(index + 1)
  }

  function reset() {
    setIndex(0)
    setReached(0)
    setDone(new Set())
    setAttempted(false)
    setStatus("editing")
    setError(null)
  }

  return {
    steps,
    step,
    index,
    reached,
    count,
    done,
    isFirst: index === 0,
    isLast,
    blockers,
    canContinue: blockers.length === 0,
    attempted,
    status,
    error,
    minutesLeft,
    /** Endowed: the step you are on already counts as half done. */
    percent: Math.round(((index + 0.5) / count) * 100),
    goTo,
    back: () => goTo(index - 1),
    next,
    skip,
    reset,
  }
}

type Wizard = ReturnType<typeof useWizard>

function StepIndicator({ wizard, className }: { wizard: Wizard; className?: string }) {
  const { steps, index, reached, done, count } = wizard
  return (
    <nav aria-label="Progress" data-slot="step-indicator" className={className}>
      <ol className="hidden items-start gap-2 sm:flex">
        {steps.map((step, i) => {
          const state =
            i === index ? "current" : done.has(step.id) ? "done" : i < index ? "skipped" : "upcoming"
          const interactive = i <= reached && i !== index
          const body = (
            <>
              <span
                aria-hidden="true"
                className={cn(
                  "grid size-6 shrink-0 place-items-center rounded-full border text-xs font-medium tabular-nums",
                  state === "current" && "border-2 border-primary text-primary",
                  state === "done" && "border-primary bg-primary text-primary-foreground",
                  (state === "skipped" || state === "upcoming") &&
                    "border-border-strong text-muted-foreground"
                )}
              >
                {state === "done" ? <CheckIcon className="size-3.5" /> : i + 1}
              </span>
              <span className="flex min-w-0 flex-col text-start">
                <span
                  className={cn(
                    "truncate text-sm",
                    state === "current" ? "font-semibold" : "font-medium text-muted-foreground"
                  )}
                >
                  <span className="sr-only">
                    {state === "done" ? "Completed: " : state === "skipped" ? "Skipped: " : ""}
                  </span>
                  {step.label}
                </span>
                {step.optional ? (
                  <span className="text-xs text-muted-foreground">Optional</span>
                ) : null}
              </span>
            </>
          )
          return (
            <li
              key={step.id}
              aria-current={state === "current" ? "step" : undefined}
              className="flex min-w-0 flex-1 items-start gap-2 last:flex-none"
            >
              {interactive ? (
                <button
                  type="button"
                  onClick={() => wizard.goTo(i)}
                  className="focus-ring flex min-w-0 items-start gap-2 rounded-control pe-1 ready:hover:text-foreground"
                >
                  {body}
                </button>
              ) : (
                <div className="flex min-w-0 items-start gap-2">{body}</div>
              )}
              {i < count - 1 ? (
                <span
                  aria-hidden="true"
                  className={cn("mt-3 h-px min-w-4 flex-1", i < index ? "bg-primary" : "bg-border-strong")}
                />
              ) : null}
            </li>
          )
        })}
      </ol>
      <div className="flex flex-col gap-2 sm:hidden">
        <div className="flex items-baseline justify-between gap-2">
          <p className="truncate text-sm font-semibold">{wizard.step.label}</p>
          <p className="shrink-0 text-xs text-muted-foreground tabular-nums">
            Step {index + 1} of {count}
          </p>
        </div>
        <Progress value={wizard.percent} aria-label={`Step ${index + 1} of ${count}`} />
      </div>
    </nav>
  )
}

function StepPanel({
  wizard,
  children,
  className,
}: {
  wizard: Wizard
  children: React.ReactNode
  className?: string
}) {
  const headingId = React.useId()
  const headingRef = React.useRef<HTMLHeadingElement>(null)
  const first = React.useRef(true)

  React.useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    headingRef.current?.focus()
  }, [wizard.index])

  const { step, index, count } = wizard
  return (
    <section
      aria-labelledby={headingId}
      data-slot="step-panel"
      className={cn("flex flex-col gap-4", className)}
    >
      <header className="flex flex-col gap-1">
        <p className="text-xs text-muted-foreground tabular-nums">
          Step {index + 1} of {count}
          {step.optional ? " · Optional" : ""}
        </p>
        <h2
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="focus-ring w-fit rounded-sm text-lg font-semibold"
        >
          {step.label}
        </h2>
        {step.description ? (
          <p className="text-sm text-muted-foreground">{step.description}</p>
        ) : null}
      </header>
      {children}
    </section>
  )
}

function WizardFooter({
  wizard,
  nextLabel = "Continue",
  finishLabel = "Finish",
  backLabel = "Back",
  skipLabel = "Skip for now",
  saveExitLabel = "Save and exit",
  onSaveExit,
  className,
}: {
  wizard: Wizard
  nextLabel?: string
  /** Names the outcome: "Create project", not "Finish". */
  finishLabel?: string
  backLabel?: string
  skipLabel?: string
  saveExitLabel?: string
  onSaveExit?: () => void
  className?: string
}) {
  const messageId = React.useId()
  const { step, blockers, canContinue, isFirst, isLast, status, error, attempted, minutesLeft } =
    wizard
  const busy = status === "submitting"
  const blocked = !canContinue
  const first = blockers[0]
  const message = blocked
    ? blockers.length > 1
      ? `${first} (+${blockers.length - 1} more)`
      : (first ?? "")
    : (error ?? (minutesLeft > 0 ? `About ${minutesLeft} min left` : ""))
  const loud = Boolean(error) || (blocked && attempted)

  return (
    <div
      data-slot="wizard-footer"
      className={cn("flex flex-col gap-3 border-t border-border pt-4", className)}
    >
      <p
        id={messageId}
        role={error ? "alert" : "status"}
        className={cn(
          "flex min-h-5 items-center gap-1.5 text-sm",
          loud ? "font-medium text-foreground" : "text-muted-foreground"
        )}
      >
        {loud && message ? (
          <TriangleAlertIcon aria-hidden="true" className="size-4 shrink-0 text-warning" />
        ) : null}
        {message}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {!isFirst ? (
            <Button variant="ghost" onClick={wizard.back} disabled={busy}>
              {backLabel}
            </Button>
          ) : null}
          {onSaveExit ? (
            <Button variant="ghost" onClick={onSaveExit} disabled={busy}>
              {saveExitLabel}
            </Button>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          {step.optional && !isLast ? (
            <Button variant="ghost" onClick={wizard.skip} disabled={busy}>
              {skipLabel}
            </Button>
          ) : null}
          <Button
            aria-disabled={blocked || undefined}
            aria-describedby={message ? messageId : undefined}
            loading={busy}
            onClick={() => void wizard.next()}
          >
            {isLast ? finishLabel : nextLabel}
          </Button>
        </div>
      </div>
    </div>
  )
}

/** The finish line: say what happened and what to do next. Focus lands on the heading. */
function StepperComplete({
  title,
  description,
  details,
  children,
  className,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  /** What was created, as label/value pairs. */
  details?: readonly { label: string; value: React.ReactNode }[]
  /** The next actions, as buttons. */
  children?: React.ReactNode
  className?: string
}) {
  const headingRef = React.useRef<HTMLHeadingElement>(null)
  React.useEffect(() => {
    headingRef.current?.focus()
  }, [])
  return (
    <div
      data-slot="stepper-complete"
      className={cn("flex flex-col items-center gap-4 px-4 py-10 text-center", className)}
    >
      <span
        aria-hidden="true"
        className="grid size-14 animate-pop place-items-center rounded-full border border-success/40 bg-success/10 text-success"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="size-7"
        >
          <path d="M5 12.5l4.5 4.5L19 7.5" pathLength={1} strokeDasharray={1} className="animate-draw" />
        </svg>
      </span>
      <div className="flex max-w-prose flex-col gap-1">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="focus-ring mx-auto w-fit rounded-sm text-xl font-semibold"
        >
          {title}
        </h2>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {details && details.length > 0 ? (
        <dl className="grid w-full max-w-sm grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-card border border-border bg-card p-3 text-start text-sm">
          {details.map((detail) => (
            <React.Fragment key={detail.label}>
              <dt className="text-muted-foreground">{detail.label}</dt>
              <dd className="min-w-0 truncate font-medium">{detail.value}</dd>
            </React.Fragment>
          ))}
        </dl>
      ) : null}
      {children ? <div className="flex flex-wrap justify-center gap-2">{children}</div> : null}
    </div>
  )
}

type CompletionItem = {
  id: string
  label: string
  done: boolean
  hint?: string
  action?: { label: string; onSelect?: () => void; href?: string }
}

/**
 * What is left, kept in view. An unfinished list nags (Zeigarnik) in a useful way: the count
 * and the next step are always visible, and the first item is usually already done so the bar
 * starts above zero. When everything is done it says so, quietly, and can be dismissed.
 */
function CompletionMeter({
  title = "Finish setting up",
  items,
  onDismiss,
  className,
}: {
  title?: string
  items: readonly CompletionItem[]
  onDismiss?: () => void
  className?: string
}) {
  const headingId = React.useId()
  const total = items.length
  const completed = items.filter((item) => item.done).length
  const percent = total === 0 ? 100 : Math.round((completed / total) * 100)
  const allDone = completed === total

  return (
    <section
      aria-labelledby={headingId}
      data-slot="completion-meter"
      className={cn("rounded-card border border-border bg-card p-4", className)}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={headingId} className="text-sm font-semibold">
            {allDone ? "All set" : title}
          </h2>
          <p className="text-sm text-muted-foreground">
            {allDone
              ? "Everything on the list is done."
              : `${completed} of ${total} done, ${total - completed} to go.`}
          </p>
        </div>
        <span aria-hidden="true" className="text-sm font-medium tabular-nums">
          {percent}%
        </span>
      </div>
      <Progress value={percent} className="mt-3" aria-label={`${title}: ${percent}% complete`} />
      <ul className="mt-2 flex flex-col divide-y divide-border">
        {items.map((item) => (
          <li key={item.id} className="flex items-center gap-3 py-2">
            <span
              aria-hidden="true"
              className={cn(
                "grid size-5 shrink-0 place-items-center rounded-full border",
                item.done
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border-strong"
              )}
            >
              {item.done ? <CheckIcon className="size-3" /> : null}
            </span>
            <div className="min-w-0 flex-1">
              <p className={cn("text-sm", item.done && "text-muted-foreground")}>
                <span className="sr-only">{item.done ? "Done: " : "To do: "}</span>
                {item.label}
              </p>
              {item.hint && !item.done ? (
                <p className="text-xs text-muted-foreground">{item.hint}</p>
              ) : null}
            </div>
            {!item.done && item.action ? (
              item.action.href ? (
                <Button asChild variant="outline" size="sm">
                  <a href={item.action.href}>{item.action.label}</a>
                </Button>
              ) : (
                <Button variant="outline" size="sm" onClick={item.action.onSelect}>
                  {item.action.label}
                </Button>
              )
            ) : null}
          </li>
        ))}
      </ul>
      {allDone && onDismiss ? (
        <Button variant="ghost" size="sm" className="mt-2" onClick={onDismiss}>
          Dismiss
        </Button>
      ) : null}
    </section>
  )
}

export {
  useWizard,
  StepIndicator,
  StepPanel,
  WizardFooter,
  StepperComplete,
  CompletionMeter,
}
export type { WizardStep, WizardOptions, Wizard, CompletionItem }
