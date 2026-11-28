"use client"

import * as React from "react"

import { cn } from "@workspace/ui/lib/utils"
import { toast, undoToast } from "@workspace/ui/components/sonner"

/*
 * Swipe actions for touch lists. Swipe is invisible UI, so it is only ever an accelerator:
 * every action must also exist as a visible control (the row's ActionMenu or a detail-view
 * button). Mouse and trackpad never swipe.
 *  - At most TWO actions per side. Keep the semantics the same in every list: the START side
 *    (swipe toward the end) is affirmative / neutral (acknowledge, assign); the END side is
 *    destructive or archival. Neutral actions use surface tones, destructive ones use red.
 *  - A partial swipe reveals the buttons and waits for a TAP; that tap is the confirmation.
 *    Release past ~40% of the actions' width (or a quick flick) leaves them open, otherwise
 *    the row springs back. Tapping the row while open only closes it.
 *  - A FULL swipe never deletes instantly: it commits only for the action marked `fullSwipe`
 *    and only if that action has an `undo`; the undo toast (5s) is the safety net. Without
 *    an `undo` it simply stays open on the revealed buttons.
 *  - Every action that has an `undo` shows the undo toast after it runs (Cmd/Ctrl+Z works).
 *  - Hints: `peek` nudges the row open once, the first time it scrolls into view on a touch
 *    device (remembered in localStorage), so people learn the gesture.
 *  - Vertical scrolling is never blocked: the row uses touch-action: pan-y and drops the
 *    gesture as soon as the movement is mostly vertical. RTL mirrors the sides.
 *  - The hidden buttons are not in the Tab order until the row is open (so a long list is not
 *    full of invisible stops); screen-reader focus on one reveals the row.
 */

type SwipeAction = {
  id: string
  label: string
  icon?: React.ReactNode
  tone?: "neutral" | "destructive"
  onSelect: () => void | Promise<unknown>
  /** Reverses the action. Required for it to commit on a full swipe. */
  undo?: () => void | Promise<unknown>
  undoMessage?: React.ReactNode
  /** Commits on a full swipe (needs `undo`). One per side. */
  fullSwipe?: boolean
}

const ACTION_WIDTH = 72
const PEEK_KEY = "syncboard:swipe-hint-seen"
const OPEN_THRESHOLD = 0.4
const FLICK = 0.4 // px per ms
const FULL_SWIPE = 0.6 // of the row width

type Side = "start" | "end"

function SwipeRow({
  children,
  startActions = [],
  endActions = [],
  peek = false,
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "children"> & {
  children: React.ReactNode
  startActions?: readonly SwipeAction[]
  endActions?: readonly SwipeAction[]
  /** Nudge this row open once to teach the gesture. Set it on ONE row (the first). */
  peek?: boolean
}) {
  const start = startActions.slice(0, 2)
  const end = endActions.slice(0, 2)
  const widths = { start: start.length * ACTION_WIDTH, end: end.length * ACTION_WIDTH }

  const rowRef = React.useRef<HTMLDivElement>(null)
  const slideRef = React.useRef<HTMLDivElement>(null)
  const sign = React.useRef(1)
  const swallow = React.useRef(false)
  const gesture = React.useRef<{
    id: number
    x0: number
    y0: number
    base: number
    pos: number
    locked: boolean
    lastX: number
    lastT: number
    velocity: number
  } | null>(null)
  const [open, setOpen] = React.useState<Side | null>(null)

  function place(position: number, animated: boolean) {
    const element = slideRef.current
    if (!element) return
    element.style.transition = animated
      ? "translate var(--duration-enter) var(--ease-enter)"
      : "none"
    element.style.translate = `${position * sign.current}px 0`
  }

  // Snap to the resting position whenever the open side changes.
  React.useEffect(() => {
    const row = rowRef.current
    if (row) sign.current = getComputedStyle(row).direction === "rtl" ? -1 : 1
    place(open === "start" ? widths.start : open === "end" ? -widths.end : 0, true)
  }, [open, widths.start, widths.end])

  // Tapping anywhere else closes an open row.
  React.useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!rowRef.current?.contains(event.target as Node)) setOpen(null)
    }
    document.addEventListener("pointerdown", onPointerDown)
    return () => document.removeEventListener("pointerdown", onPointerDown)
  }, [open])

  // One-time peek on touch devices.
  React.useEffect(() => {
    if (!peek || end.length + start.length === 0) return
    const slide = slideRef.current
    if (!slide || !window.matchMedia("(pointer: coarse)").matches) return
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    try {
      if (window.localStorage.getItem(PEEK_KEY)) return
    } catch {
      return
    }
    let timer = 0
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return
        observer.disconnect()
        timer = window.setTimeout(() => {
          const direction = end.length > 0 ? -1 : 1
          const distance = direction * 44 * (getComputedStyle(slide).direction === "rtl" ? -1 : 1)
          slide.animate(
            [{ translate: "0 0" }, { translate: `${distance}px 0`, offset: 0.4 }, { translate: "0 0" }],
            { duration: 900, easing: "ease-in-out" }
          )
          try {
            window.localStorage.setItem(PEEK_KEY, "1")
          } catch {
            // Storage blocked: the hint may repeat next visit, which is harmless.
          }
        }, 500)
      },
      { threshold: 0.9 }
    )
    observer.observe(slide)
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
    }
    // The hint is configured once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peek])

  function restingPosition() {
    return open === "start" ? widths.start : open === "end" ? -widths.end : 0
  }

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.pointerType === "mouse" || widths.start + widths.end === 0) return
    sign.current = getComputedStyle(event.currentTarget).direction === "rtl" ? -1 : 1
    gesture.current = {
      id: event.pointerId,
      x0: event.clientX,
      y0: event.clientY,
      base: restingPosition(),
      pos: restingPosition(),
      locked: false,
      lastX: event.clientX,
      lastT: event.timeStamp,
      velocity: 0,
    }
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const g = gesture.current
    if (!g || g.id !== event.pointerId) return
    const dx = (event.clientX - g.x0) * sign.current
    const dy = event.clientY - g.y0
    if (!g.locked) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
      if (Math.abs(dy) > Math.abs(dx)) {
        gesture.current = null // a vertical scroll: leave it alone
        return
      }
      g.locked = true
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    const dt = event.timeStamp - g.lastT
    if (dt > 0) g.velocity = ((event.clientX - g.lastX) * sign.current) / dt
    g.lastX = event.clientX
    g.lastT = event.timeStamp

    const raw = g.base + dx
    const rowWidth = rowRef.current?.offsetWidth ?? 320
    const canFullStart = start.some((action) => action.fullSwipe && action.undo)
    const canFullEnd = end.some((action) => action.fullSwipe && action.undo)
    const maxStart = canFullStart ? rowWidth * 0.9 : widths.start
    const maxEnd = canFullEnd ? rowWidth * 0.9 : widths.end
    let position = raw
    if (raw > maxStart) position = maxStart + (raw - maxStart) * 0.25
    else if (raw < -maxEnd) position = -maxEnd + (raw + maxEnd) * 0.25
    if (raw > 0 && widths.start === 0) position = raw * 0.2
    if (raw < 0 && widths.end === 0) position = raw * 0.2
    g.pos = position
    place(position, false)
  }

  function finish(event: React.PointerEvent<HTMLDivElement>) {
    const g = gesture.current
    if (!g || g.id !== event.pointerId) return
    gesture.current = null
    if (!g.locked) return
    swallow.current = true // the click that follows a drag is not a tap

    const rowWidth = rowRef.current?.offsetWidth ?? 320
    const side: Side = g.pos >= 0 ? "start" : "end"
    const actions = side === "start" ? start : end
    const width = side === "start" ? widths.start : widths.end
    const distance = Math.abs(g.pos)

    const full = actions.find((action) => action.fullSwipe && action.undo)
    if (full && distance > rowWidth * FULL_SWIPE) {
      setOpen(null)
      place(0, true)
      void runAction(full)
      return
    }
    const towardOpen = side === "start" ? g.velocity > FLICK : g.velocity < -FLICK
    const towardClosed = side === "start" ? g.velocity < -FLICK : g.velocity > FLICK
    if (width > 0 && !towardClosed && (distance > width * OPEN_THRESHOLD || towardOpen)) {
      setOpen(side)
      place(side === "start" ? width : -width, true)
    } else {
      setOpen(null)
      place(0, true)
    }
  }

  async function runAction(action: SwipeAction) {
    setOpen(null)
    let result: void | Promise<unknown>
    try {
      result = action.onSelect()
    } catch {
      toast.error(`Couldn't ${action.label.toLowerCase()}. Nothing was changed.`)
      return
    }
    let toastId: string | number | undefined
    const undo = action.undo
    if (undo) {
      toastId = undoToast({
        message: action.undoMessage ?? `${action.label} done`,
        onUndo: async () => {
          await undo()
        },
      })
    }
    if (result instanceof Promise) {
      result.catch(() => {
        if (toastId !== undefined) toast.dismiss(toastId)
        toast.error(`Couldn't ${action.label.toLowerCase()}. Nothing was changed.`)
      })
    }
  }

  function renderActions(side: Side, actions: readonly SwipeAction[]) {
    if (actions.length === 0) return null
    return (
      <div
        data-side={side}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(null)
        }}
        className={cn(
          "absolute inset-y-0 flex",
          side === "start" ? "start-0" : "end-0"
        )}
        style={{ width: actions.length * ACTION_WIDTH }}
      >
        {actions.map((action) => (
          <button
            key={action.id}
            type="button"
            tabIndex={open === side ? 0 : -1}
            onFocus={() => setOpen(side)}
            onClick={() => void runAction(action)}
            className={cn(
              "focus-ring-inset flex flex-1 flex-col items-center justify-center gap-1 px-1 text-xs font-medium [&_svg:not([class*='size-'])]:size-5",
              action.tone === "destructive"
                ? "bg-destructive-solid text-destructive-solid-foreground"
                : "bg-secondary text-secondary-foreground"
            )}
          >
            {action.icon}
            <span className="max-w-full truncate">{action.label}</span>
          </button>
        ))}
      </div>
    )
  }

  return (
    <div
      ref={rowRef}
      data-slot="swipe-row"
      data-open={open ?? undefined}
      className={cn("relative overflow-hidden", className)}
      {...props}
    >
      {renderActions("start", start)}
      {renderActions("end", end)}
      <div
        ref={slideRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finish}
        onPointerCancel={finish}
        onClickCapture={(event) => {
          if (swallow.current) {
            swallow.current = false
            event.preventDefault()
            event.stopPropagation()
          } else if (open) {
            event.preventDefault()
            event.stopPropagation()
            setOpen(null)
          }
        }}
        className="relative touch-pan-y bg-card"
      >
        {children}
      </div>
    </div>
  )
}

export { SwipeRow }
export type { SwipeAction }
