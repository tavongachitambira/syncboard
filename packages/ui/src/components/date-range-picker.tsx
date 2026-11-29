"use client"

import * as React from "react"
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react"

import { cn } from "@workspace/ui/lib/utils"
import {
  DEFAULT_PRESETS,
  addDays,
  addMonths,
  compareDays,
  datePlaceholder,
  diffDays,
  endOfMonth,
  isSameDay,
  monthGrid,
  parseDateInput,
  parseISODate,
  startOfDay,
  startOfMonth,
  toISODate,
  weekStartsOn,
  type DatePreset,
  type DateRange,
} from "@workspace/ui/lib/date"
import { useMediaQuery } from "@workspace/ui/hooks/use-media-query"
import { Button } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"
import { Popover, PopoverContent, PopoverTrigger } from "@workspace/ui/components/popover"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui/components/sheet"

/*
 * Date range picker.
 *  - Presets are the fast path (Today, Last 7 days...) and apply immediately. A custom range is
 *    a DRAFT: picking days or typing dates changes the panel, and nothing reaches the page
 *    until Apply, so a half-chosen range never refreshes a dashboard.
 *  - Two ways in, always: click days or type them. Typed dates follow the locale's order and
 *    ISO (2026-11-29); a bad one says what format is expected and what is wrong.
 *  - The range is previewed as you move toward the end date (pointer or keyboard). A second
 *    click before the start swaps the ends instead of throwing the first click away.
 *  - The grid is a real grid: Arrow keys move by day and week, Page Up/Down by month (Shift
 *    for year), Home/End to the week's ends, Enter or Space picks. Today is marked with a dot
 *    as well as weight; unavailable days are named in their label, not only dimmed.
 *  - Two months side by side on wide screens; one month in a bottom sheet on phones, with the
 *    presets as a row of chips and 44px day targets.
 *  - Locale is explicit (default en-US) so server and browser format dates identically.
 */

const subscribeToDay = (onChange: () => void) => {
  const timer = window.setInterval(onChange, 60_000)
  return () => window.clearInterval(timer)
}
const currentDayKey = () => toISODate(new Date())

/** Today's date, null until the client takes over (so the server render is stable). */
function useToday(override?: Date): Date | null {
  const key = React.useSyncExternalStore(subscribeToDay, currentDayKey, () => "")
  return React.useMemo(
    () => (override ? startOfDay(override) : key ? parseISODate(key) : null),
    [override, key]
  )
}

type PanelProps = {
  value: DateRange
  today: Date
  presets: readonly DatePreset[]
  onApply: (range: { from: Date; to: Date }) => void
  onCancel: () => void
  min?: Date
  max?: Date
  maxDays?: number
  locale: string
  weekStart: number
  compact: boolean
}

type EndErrors = { from: string | null; to: string | null }

function RangePanel({
  value,
  today,
  presets,
  onApply,
  onCancel,
  min,
  max,
  maxDays,
  locale,
  weekStart,
  compact,
}: PanelProps) {
  const visible = compact ? 1 : 2
  const [draft, setDraft] = React.useState<DateRange>(value)
  const [month, setMonth] = React.useState(() => startOfMonth(value.from ?? today))
  const [focused, setFocused] = React.useState<Date>(() => value.from ?? today)
  const [hover, setHover] = React.useState<Date | null>(null)
  const [focusTick, setFocusTick] = React.useState(0)
  const [texts, setTexts] = React.useState<{ from: string | null; to: string | null }>({
    from: null,
    to: null,
  })
  const [errors, setErrors] = React.useState<EndErrors>({ from: null, to: null })
  const [note, setNote] = React.useState<string | null>(null)
  const rootRef = React.useRef<HTMLDivElement>(null)
  const baseId = React.useId()

  const formats = React.useMemo(
    () => ({
      short: new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }),
      long: new Intl.DateTimeFormat(locale, {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      }),
      month: new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }),
      numeric: new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric" }),
      weekdayShort: new Intl.DateTimeFormat(locale, { weekday: "short" }),
      weekdayLong: new Intl.DateTimeFormat(locale, { weekday: "long" }),
    }),
    [locale]
  )
  const placeholder = React.useMemo(() => datePlaceholder(locale), [locale])
  const weekdays = React.useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) => {
        const day = new Date(2024, 0, 7 + weekStart + i) // 7 Jan 2024 was a Sunday
        return { short: formats.weekdayShort.format(day), long: formats.weekdayLong.format(day) }
      }),
    [formats, weekStart]
  )

  const { from, to } = draft
  const preview = from && !to && hover ? hover : null
  const lo = from && (to ?? preview) ? (compareDays(from, to ?? preview!) <= 0 ? from : (to ?? preview)) : from
  const hi = from && (to ?? preview) ? (compareDays(from, to ?? preview!) <= 0 ? (to ?? preview) : from) : from

  function unavailable(day: Date): string | null {
    if (min && compareDays(day, min) < 0) return `before ${formats.short.format(min)}`
    if (max && compareDays(day, max) > 0) return `after ${formats.short.format(max)}`
    if (maxDays && from && !to && Math.abs(diffDays(day, from)) >= maxDays) {
      return `ranges are limited to ${maxDays} days`
    }
    return null
  }

  function pick(day: Date) {
    const reason = unavailable(day)
    setFocused(day)
    if (reason) {
      setNote(`That date is unavailable: ${reason}.`)
      return
    }
    setNote(null)
    setTexts({ from: null, to: null })
    setErrors({ from: null, to: null })
    if (!from || to) {
      setDraft({ from: day, to: null })
      return
    }
    setDraft(compareDays(day, from) < 0 ? { from: day, to: from } : { from, to: day })
  }

  function ensureVisible(day: Date) {
    const lastMonth = addMonths(month, visible - 1)
    if (compareDays(day, startOfMonth(month)) < 0) setMonth(startOfMonth(day))
    else if (compareDays(day, endOfMonth(lastMonth)) > 0) {
      setMonth(startOfMonth(addMonths(day, -(visible - 1))))
    }
  }

  function moveFocus(next: Date) {
    let target = next
    if (min && compareDays(target, min) < 0) target = min
    if (max && compareDays(target, max) > 0) target = max
    setFocused(target)
    setHover(from && !to ? target : null)
    ensureVisible(target)
    setFocusTick((tick) => tick + 1)
  }

  React.useEffect(() => {
    if (focusTick === 0) return
    rootRef.current
      ?.querySelector<HTMLButtonElement>(`[data-day="${toISODate(focused)}"]`)
      ?.focus()
    // Only a key press asks for focus to move; later renders must not steal it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTick])

  function onGridKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const cell = (event.target as HTMLElement).closest<HTMLElement>("[data-day]")
    if (!cell) return
    const direction = getComputedStyle(cell).direction === "rtl" ? -1 : 1
    let next: Date
    switch (event.key) {
      case "ArrowLeft":
        next = addDays(focused, -direction)
        break
      case "ArrowRight":
        next = addDays(focused, direction)
        break
      case "ArrowUp":
        next = addDays(focused, -7)
        break
      case "ArrowDown":
        next = addDays(focused, 7)
        break
      case "PageUp":
        next = addMonths(focused, event.shiftKey ? -12 : -1)
        break
      case "PageDown":
        next = addMonths(focused, event.shiftKey ? 12 : 1)
        break
      case "Home":
        next = addDays(focused, -((focused.getDay() - weekStart + 7) % 7))
        break
      case "End":
        next = addDays(focused, 6 - ((focused.getDay() - weekStart + 7) % 7))
        break
      default:
        return
    }
    event.preventDefault()
    moveFocus(next)
  }

  /* Typed dates ------------------------------------------------------- */

  function outOfBounds(date: Date): string | null {
    if (min && compareDays(date, min) < 0) return `Dates before ${formats.short.format(min)} aren't available.`
    if (max && compareDays(date, max) > 0) return `Dates after ${formats.short.format(max)} aren't available.`
    return null
  }

  function onType(which: "from" | "to", text: string) {
    setTexts((current) => ({ ...current, [which]: text }))
    const date = parseDateInput(text, locale)
    if (!date) return
    const bounds = outOfBounds(date)
    if (bounds) {
      setErrors((current) => ({ ...current, [which]: bounds }))
      return
    }
    if (which === "to" && from && compareDays(date, from) < 0) {
      setErrors((current) => ({ ...current, to: "The end date is before the start date." }))
      return
    }
    setErrors((current) => ({ ...current, [which]: null }))
    setNote(null)
    setDraft((current) =>
      which === "from"
        ? { from: date, to: current.to && compareDays(date, current.to) > 0 ? null : current.to }
        : { ...current, to: date }
    )
    setMonth(startOfMonth(which === "to" ? addMonths(date, -(visible - 1)) : date))
  }

  function onTypedBlur(which: "from" | "to") {
    const text = texts[which]
    if (text === null) return
    if (text.trim() === "") {
      setDraft((current) => ({ ...current, [which]: null }))
      setTexts((current) => ({ ...current, [which]: null }))
      return
    }
    const date = parseDateInput(text, locale)
    if (!date) {
      setErrors((current) => ({
        ...current,
        [which]: `Use ${placeholder}, for example ${formats.numeric.format(today)}.`,
      }))
      return
    }
    if (!errors[which]) setTexts((current) => ({ ...current, [which]: null }))
  }

  /* Render ------------------------------------------------------------ */

  const complete = Boolean(from && to)
  const dayCount = from && to ? diffDays(to, from) + 1 : 0
  const summary =
    from && to
      ? `${formats.short.format(from)} – ${formats.short.format(to)} · ${dayCount} day${dayCount === 1 ? "" : "s"}`
      : from
        ? "Pick an end date"
        : "Pick a start date"
  const tabbable = (() => {
    const last = endOfMonth(addMonths(month, visible - 1))
    return compareDays(focused, startOfMonth(month)) >= 0 && compareDays(focused, last) <= 0
      ? focused
      : startOfMonth(month)
  })()

  const canGoBack = !(min && compareDays(endOfMonth(addMonths(month, -1)), min) < 0)
  const canGoForward = !(max && compareDays(startOfMonth(addMonths(month, visible)), max) > 0)

  const presetButtons = presets.map((preset) => {
    const range = preset.range(today)
    const active =
      Boolean(value.from && value.to && range.from && range.to) &&
      isSameDay(value.from!, range.from!) &&
      isSameDay(value.to!, range.to!)
    return (
      <Button
        key={preset.id}
        variant="ghost"
        size="sm"
        aria-pressed={active}
        className={cn(compact ? "shrink-0 border border-border" : "justify-start")}
        onClick={() => {
          if (range.from && range.to) onApply({ from: range.from, to: range.to })
        }}
      >
        {preset.label}
      </Button>
    )
  })

  const months = Array.from({ length: visible }, (_, index) => addMonths(month, index))

  return (
    <div
      ref={rootRef}
      data-slot="date-range-panel"
      className={cn("flex", compact ? "flex-col gap-3" : "flex-row")}
    >
      {compact ? (
        <div role="group" aria-label="Quick ranges" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
          {presetButtons}
        </div>
      ) : (
        <div
          role="group"
          aria-label="Quick ranges"
          className="flex w-40 shrink-0 flex-col gap-0.5 border-e border-border p-2"
        >
          {presetButtons}
        </div>
      )}

      <div className={cn("flex flex-col gap-3", !compact && "p-3")}>
        <div className="flex flex-wrap items-start gap-2">
          {(["from", "to"] as const).map((which) => {
            const fieldId = `${baseId}-${which}`
            const errorId = `${fieldId}-error`
            const date = draft[which]
            return (
              <div key={which} className="flex min-w-0 flex-1 basis-32 flex-col gap-1">
                <label htmlFor={fieldId} className="text-xs text-muted-foreground">
                  {which === "from" ? "Start date" : "End date"}
                </label>
                <Input
                  id={fieldId}
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder={placeholder}
                  value={texts[which] ?? (date ? formats.numeric.format(date) : "")}
                  aria-invalid={errors[which] ? true : undefined}
                  aria-describedby={errors[which] ? errorId : undefined}
                  className="tabular-nums"
                  onChange={(event) => onType(which, event.target.value)}
                  onBlur={() => onTypedBlur(which)}
                />
                {errors[which] ? (
                  <p id={errorId} role="alert" className="text-xs text-foreground">
                    {errors[which]}
                  </p>
                ) : null}
              </div>
            )
          })}
        </div>

        <div className={cn("flex gap-4", compact && "justify-center")} onKeyDown={onGridKeyDown}>
          {months.map((first, index) => {
            const headingId = `${baseId}-month-${index}`
            const weeks = monthGrid(first, weekStart)
            return (
              <div key={toISODate(first)} className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-1">
                  {index === 0 ? (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Previous month"
                      aria-disabled={!canGoBack || undefined}
                      onClick={() => canGoBack && setMonth(addMonths(month, -1))}
                    >
                      <ChevronLeftIcon className="rtl:rotate-180" />
                    </Button>
                  ) : (
                    <span className="size-8 pointer-coarse:size-11" aria-hidden="true" />
                  )}
                  <h3
                    id={headingId}
                    aria-live="polite"
                    className="text-sm font-semibold"
                  >
                    {formats.month.format(first)}
                  </h3>
                  {index === visible - 1 ? (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Next month"
                      aria-disabled={!canGoForward || undefined}
                      onClick={() => canGoForward && setMonth(addMonths(month, 1))}
                    >
                      <ChevronRightIcon className="rtl:rotate-180" />
                    </Button>
                  ) : (
                    <span className="size-8 pointer-coarse:size-11" aria-hidden="true" />
                  )}
                </div>
                <div
                  role="grid"
                  aria-labelledby={headingId}
                  className="flex flex-col"
                  onMouseLeave={() => setHover(null)}
                >
                  <div role="row" className="grid grid-cols-7">
                    {weekdays.map((weekday) => (
                      <div
                        key={weekday.long}
                        role="columnheader"
                        aria-label={weekday.long}
                        className="grid h-7 place-items-center text-xs text-muted-foreground"
                      >
                        {weekday.short.slice(0, 2)}
                      </div>
                    ))}
                  </div>
                  {weeks.map((week, weekIndex) => (
                    <div key={weekIndex} role="row" className="grid grid-cols-7">
                      {week.map((day, dayIndex) => {
                        if (!day) return <div key={dayIndex} role="gridcell" />
                        const iso = toISODate(day)
                        const reason = unavailable(day)
                        const isStart = lo !== null && isSameDay(day, lo)
                        const isEnd = hi !== null && isSameDay(day, hi)
                        const endpoint = (isStart || isEnd) && Boolean(lo && hi)
                        const inside =
                          lo !== null && hi !== null && compareDays(day, lo) >= 0 && compareDays(day, hi) <= 0
                        const startsRow = isStart || dayIndex === 0 || !week[dayIndex - 1]
                        const endsRow = isEnd || dayIndex === 6 || !week[dayIndex + 1]
                        return (
                          <div
                            key={iso}
                            role="gridcell"
                            aria-selected={inside || undefined}
                            className={cn(
                              inside && "bg-selection",
                              inside && startsRow && "rounded-s-control",
                              inside && endsRow && "rounded-e-control"
                            )}
                          >
                            <button
                              type="button"
                              data-day={iso}
                              tabIndex={isSameDay(day, tabbable) ? 0 : -1}
                              aria-disabled={reason ? true : undefined}
                              aria-label={`${formats.long.format(day)}${reason ? `, unavailable: ${reason}` : ""}`}
                              onClick={() => pick(day)}
                              onMouseEnter={() => setHover(day)}
                              onFocus={() => {
                                setFocused(day)
                                if (from && !to) setHover(day)
                              }}
                              className={cn(
                                "focus-ring-inset relative grid size-8 w-full place-items-center rounded-control text-sm tabular-nums pointer-coarse:size-11 pointer-coarse:w-full",
                                endpoint
                                  ? "bg-primary font-semibold text-primary-foreground"
                                  : inside
                                    ? "rounded-none text-foreground"
                                    : "ready:hover:bg-muted",
                                reason && "cursor-not-allowed text-subtle",
                                isSameDay(day, today) &&
                                  "font-semibold after:absolute after:bottom-1 after:size-1 after:rounded-full after:bg-current"
                              )}
                            >
                              {day.getDate()}
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <p aria-live="polite" className="min-w-0 text-sm text-muted-foreground tabular-nums">
            {note ?? summary}
            {maxDays && !note ? ` (up to ${maxDays})` : ""}
          </p>
          <div className="flex items-center gap-1">
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              aria-disabled={!complete || undefined}
              onClick={() => {
                if (from && to) onApply({ from, to })
              }}
            >
              Apply
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

function DateRangePicker({
  value,
  onChange,
  label = "Date range",
  presets = DEFAULT_PRESETS,
  min,
  max,
  maxDays,
  locale = "en-US",
  weekStartsOn: weekStartProp,
  today: todayProp,
  disabled,
  className,
  id,
}: {
  value: DateRange
  /** Called with a complete range, from Apply or a preset. */
  onChange: (range: { from: Date; to: Date }) => void
  label?: string
  presets?: readonly DatePreset[]
  min?: Date
  max?: Date
  /** Longest allowed range, in days. */
  maxDays?: number
  locale?: string
  /** 0 = Sunday ... 6 = Saturday. Defaults to the locale's first day. */
  weekStartsOn?: number
  today?: Date
  disabled?: boolean
  className?: string
  id?: string
}) {
  const [open, setOpen] = React.useState(false)
  const compact = useMediaQuery("(max-width: 639px)")
  const today = useToday(todayProp)
  const weekStart = weekStartProp ?? weekStartsOn(locale)

  const shortFormat = React.useMemo(
    () => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }),
    [locale]
  )
  const { from, to } = value
  const dates =
    from && to
      ? isSameDay(from, to)
        ? shortFormat.format(from)
        : `${shortFormat.format(from)} – ${shortFormat.format(to)}`
      : "Select dates"
  const presetLabel =
    today && from && to
      ? presets.find((preset) => {
          const range = preset.range(today)
          return (
            range.from !== null &&
            range.to !== null &&
            isSameDay(range.from, from) &&
            isSameDay(range.to, to)
          )
        })?.label
      : undefined

  function apply(range: { from: Date; to: Date }) {
    onChange(range)
    setOpen(false)
  }

  const trigger = (
    <Button
      id={id}
      variant="outline"
      disabled={disabled}
      aria-label={`${label}: ${presetLabel ? `${presetLabel}, ` : ""}${dates}`}
      className={cn("min-w-0 justify-start gap-2", className)}
    >
      <CalendarIcon data-icon="inline-start" />
      <span className="truncate">{presetLabel ?? dates}</span>
      {presetLabel ? (
        <span className="hidden truncate text-muted-foreground sm:inline">{dates}</span>
      ) : null}
    </Button>
  )

  const panel = today ? (
    <RangePanel
      value={value}
      today={today}
      presets={presets}
      onApply={apply}
      onCancel={() => setOpen(false)}
      min={min}
      max={max}
      maxDays={maxDays}
      locale={locale}
      weekStart={weekStart}
      compact={compact}
    />
  ) : null

  if (compact) {
    return (
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>{trigger}</SheetTrigger>
        <SheetContent side="bottom">
          <SheetHeader>
            <SheetTitle>{label}</SheetTitle>
            <SheetDescription className="sr-only">
              Choose a start and an end date, or pick a quick range.
            </SheetDescription>
          </SheetHeader>
          <div className="overflow-y-auto px-4 pb-4">{panel}</div>
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-0">
        {panel}
      </PopoverContent>
    </Popover>
  )
}

export { DateRangePicker }
export type { DateRange, DatePreset }
