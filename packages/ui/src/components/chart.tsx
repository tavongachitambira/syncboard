"use client"

import * as React from "react"
import {
  ArrowDownRightIcon,
  ArrowUpRightIcon,
  ChartColumnIcon,
  MinusIcon,
  TableIcon,
} from "lucide-react"

import { cn } from "@workspace/ui/lib/utils"
import { Button } from "@workspace/ui/components/button"
import { Skeleton } from "@workspace/ui/components/skeleton"

/*
 * Charts that do not lie. Pure SVG, no chart library.
 *
 * Honesty
 *  - Bars always start at zero. A line chart may be zoomed with baseline="auto", but then the
 *    chart says so in words under the plot ("The vertical axis starts at 40, not zero").
 *  - One value axis, never two. Two measures of different scale are two charts.
 *  - Lines are banked toward 45 degrees: the plot's aspect ratio is chosen so the median
 *    segment rises at about 45 degrees (Cleveland), then clamped so it stays usable.
 *  - Nothing is hidden: tiny non-zero bars keep a 2px minimum, missing data is a gap in the
 *    line (never a zero), and the same numbers are always available as a table.
 *
 * Colour
 *  - One series uses --chart-focus (the accent); everything else is the fixed-order categorical
 *    palette --chart-1..5 (validated in light and dark), assigned by the series' position in
 *    the FULL list, so hiding a series never repaints the others. A sixth series is not
 *    invented: fold it into "Other" before charting.
 *  - Text never wears a series colour: labels, values and legends use text tokens and a small
 *    swatch carries the identity.
 *
 * Marks and anatomy
 *  - Bars are at most 24px wide with a 4px rounded data end, square at the baseline, and a 2px
 *    surface gap between neighbours. Lines are 2px with round joins; markers are 8px with a
 *    2px surface ring. Gridlines are 1px hairlines, the baseline is the stronger hairline.
 *  - Two or more series always get a legend (a button per series that toggles it; the last
 *    visible series cannot be hidden). Up to four line series are also labelled at the line
 *    end. A number is printed only where it helps (the maximum), never on every point.
 *
 * Interaction and access
 *  - Hover or touch-drag shows a crosshair and tooltip; the chart is focusable and Left/Right,
 *    Home/End move through the points, announced through a live region. The tooltip is a
 *    convenience: the data table (a button above the chart) is the complete alternative and
 *    is also what assistive tech reads. Time runs left to right in every language.
 */

type ChartSeries = {
  id: string
  label: string
  /** One value per label; null is a gap. */
  values: readonly (number | null)[]
}

const COMPACT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 })
const FULL = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 })
const SERIES_VARS = ["--chart-1", "--chart-2", "--chart-3", "--chart-4", "--chart-5"] as const

/** The colour for the series at this position in the FULL series list. */
function seriesColor(index: number): string {
  const name = SERIES_VARS[index]
  return name ? `var(${name})` : "var(--chart-context)"
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const isNumber = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value)

/** Round axis bounds and ticks: [0, 87] -> 0, 20, 40, 60, 80, 100. */
function niceScale(minValue: number, maxValue: number, target = 5) {
  const min = minValue
  let max = maxValue
  if (!(max > min)) max = min + (min === 0 ? 1 : Math.abs(min) * 0.1)
  const rough = (max - min) / target
  const power = 10 ** Math.floor(Math.log10(rough))
  const fraction = rough / power
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10
  const step = nice * power
  const first = Math.floor(min / step) * step
  const last = Math.ceil(max / step) * step
  const ticks: number[] = []
  for (let value = first; value <= last + step / 2; value += step) {
    ticks.push(Number(value.toFixed(10)))
  }
  return { min: Number(first.toFixed(10)), max: Number(last.toFixed(10)), ticks }
}

/** Plot height / width that makes the median segment rise at 45 degrees. */
function bankedRatio(
  valueSets: readonly (readonly (number | null)[])[],
  scale: { min: number; max: number },
  count: number
) {
  if (count < 2) return 0.4
  const range = scale.max - scale.min
  const slopes: number[] = []
  for (const values of valueSets) {
    for (let i = 1; i < count; i++) {
      const a = values[i - 1]
      const b = values[i]
      if (!isNumber(a) || !isNumber(b)) continue
      const rise = Math.abs(b - a) / range
      if (rise > 0) slopes.push(rise * (count - 1))
    }
  }
  if (slopes.length === 0) return 0.4
  slopes.sort((p, q) => p - q)
  const median = slopes[Math.floor(slopes.length / 2)] ?? 1
  return median > 0 ? 1 / median : 0.4
}

/** Nudges end-of-line labels apart so they never overlap. */
function spreadLabels(ys: readonly number[], gap: number, minY: number, maxY: number) {
  const order = ys.map((y, index) => ({ y, index })).sort((a, b) => a.y - b.y)
  let previous = -Infinity
  for (const item of order) {
    item.y = Math.max(item.y, previous + gap, minY)
    previous = item.y
  }
  let following = Infinity
  for (let i = order.length - 1; i >= 0; i--) {
    const item = order[i]
    if (!item) continue
    item.y = Math.min(item.y, following - gap, maxY)
    following = item.y
  }
  const result = new Array<number>(ys.length).fill(0)
  for (const item of order) result[item.index] = item.y
  return result
}

function roundedTop(x: number, baseY: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h)
  const top = baseY - h
  return `M${x},${baseY}V${top + rr}Q${x},${top} ${x + rr},${top}H${x + w - rr}Q${x + w},${top} ${x + w},${top + rr}V${baseY}Z`
}

function roundedBottom(x: number, baseY: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h)
  const bottom = baseY + h
  return `M${x},${baseY}V${bottom - rr}Q${x},${bottom} ${x + rr},${bottom}H${x + w - rr}Q${x + w},${bottom} ${x + w},${bottom - rr}V${baseY}Z`
}

function linePath(
  values: readonly (number | null)[],
  x: (index: number) => number,
  y: (value: number) => number
) {
  let d = ""
  let pen = false
  values.forEach((value, index) => {
    if (!isNumber(value)) {
      pen = false
      return
    }
    d += `${pen ? "L" : "M"}${x(index).toFixed(1)},${y(value).toFixed(1)}`
    pen = true
  })
  return d
}

function lastIndexOfValue(values: readonly (number | null)[]) {
  for (let i = values.length - 1; i >= 0; i--) if (isNumber(values[i])) return i
  return null
}

/** Width of an element, kept current. Zero until the first measurement. */
function useWidth() {
  const [width, setWidth] = React.useState(0)
  const observer = React.useRef<ResizeObserver | null>(null)
  const measure = React.useCallback((node: HTMLDivElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!node) return
    const next = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) setWidth(Math.round(entry.contentRect.width))
    })
    next.observe(node)
    observer.current = next
  }, [])
  return [measure, width] as const
}

/** Which point is being inspected, by pointer, touch or keyboard. */
function usePlotCursor(count: number, locate: (offsetX: number) => number) {
  const [index, setIndex] = React.useState<number | null>(null)
  const focused = React.useRef(false)
  const active = index !== null && count > 0 ? Math.min(index, count - 1) : null

  function place(event: React.PointerEvent<HTMLElement>) {
    if (count === 0) return
    const box = event.currentTarget.getBoundingClientRect()
    setIndex(clamp(locate(event.clientX - box.left), 0, count - 1))
  }

  const bind = {
    tabIndex: 0,
    onPointerDown: place,
    onPointerMove: place,
    onPointerLeave: (event: React.PointerEvent<HTMLElement>) => {
      if (event.pointerType === "mouse" && !focused.current) setIndex(null)
    },
    onFocus: () => {
      focused.current = true
      setIndex((current) => current ?? Math.max(0, count - 1))
    },
    onBlur: () => {
      focused.current = false
      setIndex(null)
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      if (count === 0) return
      const current = active ?? count - 1
      let next: number
      switch (event.key) {
        case "ArrowRight":
          next = current + 1
          break
        case "ArrowLeft":
          next = current - 1
          break
        case "Home":
          next = 0
          break
        case "End":
          next = count - 1
          break
        case "Escape":
          setIndex(null)
          return
        default:
          return
      }
      event.preventDefault()
      setIndex(clamp(next, 0, count - 1))
    },
  }
  return { active, bind }
}

/* ------------------------------------------------------------------ */
/* Shared pieces                                                       */

type TipRow = { color?: string; label: string; value: string; strong?: boolean }

function ChartTooltip({
  x,
  top,
  containerWidth,
  title,
  rows,
}: {
  x: number
  top: number
  containerWidth: number
  title: string
  rows: readonly TipRow[]
}) {
  const flip = x > containerWidth / 2
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute z-(--z-popover) min-w-36 rounded-tooltip border border-border bg-popover px-2.5 py-1.5 text-xs shadow-overlay"
      // Physical left: this follows pointer coordinates inside a chart that never mirrors.
      style={{
        left: x,
        top,
        transform: flip ? "translateX(calc(-100% - 12px))" : "translateX(12px)",
      }}
    >
      <p className="mb-1 font-medium text-foreground">{title}</p>
      <ul className="flex flex-col gap-0.5">
        {rows.map((row) => (
          <li key={row.label} className="flex items-center gap-2">
            {row.color ? (
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: row.color }}
              />
            ) : (
              <span aria-hidden="true" className="size-2 shrink-0" />
            )}
            <span className="text-muted-foreground">{row.label}</span>
            <span
              className={cn(
                "ms-auto ps-3 tabular-nums text-foreground",
                row.strong ? "font-semibold" : "font-medium"
              )}
            >
              {row.value}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Legend({
  series,
  hidden,
  onToggle,
}: {
  series: readonly ChartSeries[]
  hidden: ReadonlySet<string>
  onToggle: (id: string) => void
}) {
  if (series.length < 2) return null
  return (
    <ul aria-label="Series" className="flex flex-wrap gap-x-2 gap-y-1">
      {series.map((item, index) => {
        const off = hidden.has(item.id)
        return (
          <li key={item.id}>
            <button
              type="button"
              aria-pressed={!off}
              onClick={() => onToggle(item.id)}
              className="focus-ring hit-area inline-flex h-6 items-center gap-1.5 rounded-sm px-1.5 text-xs ready:hover:bg-muted"
            >
              <span
                aria-hidden="true"
                className="size-2.5 rounded-sm"
                style={
                  off
                    ? { boxShadow: `inset 0 0 0 1.5px ${seriesColor(index)}` }
                    : { backgroundColor: seriesColor(index) }
                }
              />
              <span className={off ? "text-muted-foreground line-through" : "text-foreground"}>
                {item.label}
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function DataTable({
  caption,
  labelHeader,
  labels,
  series,
  format,
  visible,
}: {
  caption: string
  labelHeader: string
  labels: readonly string[]
  series: readonly ChartSeries[]
  format: (value: number) => string
  visible: boolean
}) {
  return (
    <div
      className={visible ? "overflow-x-auto" : "sr-only"}
      {...(visible ? { tabIndex: 0, role: "region", "aria-label": `${caption}, data table` } : {})}
    >
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-border text-xs text-muted-foreground">
            <th scope="col" className="py-1.5 pe-3 text-start font-medium">
              {labelHeader}
            </th>
            {series.map((item) => (
              <th key={item.id} scope="col" className="px-3 py-1.5 text-end font-medium">
                {item.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {labels.map((label, row) => (
            <tr key={`${label}-${row}`}>
              <th scope="row" className="py-1.5 pe-3 text-start font-normal text-muted-foreground">
                {label}
              </th>
              {series.map((item) => {
                const value = item.values[row]
                return (
                  <td key={item.id} className="px-3 py-1.5 text-end tabular-nums">
                    {isNumber(value) ? format(value) : "–"}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ChartShell({
  title,
  description,
  unit,
  legend,
  view,
  onView,
  chart,
  table,
  note,
  className,
}: {
  title: string
  description?: string
  unit?: string
  legend: React.ReactNode
  view: "chart" | "table"
  onView: (view: "chart" | "table") => void
  chart: React.ReactNode
  table: React.ReactNode
  note?: string
  className?: string
}) {
  return (
    <figure
      data-slot="chart"
      data-view={view}
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-card border border-border bg-card p-4",
        className
      )}
    >
      <figcaption className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold">{title}</p>
          {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0"
          onClick={() => onView(view === "table" ? "chart" : "table")}
        >
          {view === "table" ? (
            <ChartColumnIcon data-icon="inline-start" />
          ) : (
            <TableIcon data-icon="inline-start" />
          )}
          {view === "table" ? "View chart" : "View as table"}
        </Button>
      </figcaption>
      {legend}
      {unit ? <p className="text-xs text-muted-foreground">{unit}</p> : null}
      <div className={view === "table" ? "hidden" : undefined}>{chart}</div>
      {table}
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
    </figure>
  )
}

function useSeriesToggle(series: readonly ChartSeries[]) {
  const [hidden, setHidden] = React.useState<ReadonlySet<string>>(() => new Set())
  function toggle(id: string) {
    setHidden((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else if (series.length - current.size > 1) next.add(id) // the last visible one stays
      return next
    })
  }
  return [hidden, toggle] as const
}

/* ------------------------------------------------------------------ */
/* Line chart                                                          */

function LineChart({
  title,
  description,
  labels,
  series,
  format,
  unit,
  baseline = "zero",
  area = false,
  labelHeader = "Period",
  className,
}: {
  title: string
  description?: string
  labels: readonly string[]
  series: readonly ChartSeries[]
  /** Formats values for the axis, tooltip and table. */
  format?: (value: number) => string
  /** What the vertical axis measures: "Incidents per day". */
  unit?: string
  /** "auto" zooms to the data and says so under the chart. */
  baseline?: "zero" | "auto"
  /** A 10% fill under a single series. */
  area?: boolean
  labelHeader?: string
  className?: string
}) {
  const [hidden, toggle] = useSeriesToggle(series)
  const [view, setView] = React.useState<"chart" | "table">("chart")
  const [measure, width] = useWidth()
  const n = labels.length

  const shown = series
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => !hidden.has(item.id))
  const numbers = shown.flatMap(({ item }) => item.values.filter(isNumber))
  const dataMin = numbers.length > 0 ? Math.min(...numbers) : 0
  const dataMax = numbers.length > 0 ? Math.max(...numbers) : 1
  const zero = baseline === "zero"
  const scale = niceScale(zero ? Math.min(0, dataMin) : dataMin, zero ? Math.max(0, dataMax) : dataMax)
  const axisFormat = format ?? ((value: number) => COMPACT.format(value))
  const tipFormat = format ?? ((value: number) => FULL.format(value))
  const yTexts = scale.ticks.map(axisFormat)

  const direct = shown.length >= 2 && shown.length <= 4 && width >= 480
  const top = 12
  const bottom = 28
  const left = Math.ceil(Math.max(...yTexts.map((text) => text.length)) * 6.5) + 12
  const right = direct
    ? Math.min(
        120,
        Math.max(...shown.map(({ item }) => Math.min(item.label.length, 16))) * 6.2 + 22
      )
    : 14
  const plotW = Math.max(0, width - left - right)
  const ratio = clamp(
    bankedRatio(
      shown.map(({ item }) => item.values),
      scale,
      n
    ),
    0.25,
    0.667
  )
  const plotH = clamp(Math.round(plotW * ratio), 150, 320)
  const height = plotH + top + bottom
  const span = scale.max - scale.min

  const x = (i: number) => left + (n <= 1 ? plotW / 2 : (i * plotW) / (n - 1))
  const y = (value: number) => top + plotH * (1 - (value - scale.min) / span)

  const { active, bind } = usePlotCursor(n, (offsetX) =>
    n <= 1 ? 0 : Math.round(((offsetX - left) / plotW) * (n - 1))
  )

  const single = series.length === 1
  const colorOf = (index: number) => (single ? "var(--chart-focus)" : seriesColor(index))
  const rows: TipRow[] =
    active === null
      ? []
      : shown.map(({ item, index }) => {
          const value = item.values[active]
          return {
            color: colorOf(index),
            label: item.label,
            value: isNumber(value) ? tipFormat(value) : "No data",
          }
        })
  const announcement =
    active === null
      ? ""
      : `${labels[active] ?? ""}: ${rows.map((row) => `${row.label} ${row.value}`).join(", ")}`

  const maxLabels = Math.max(2, Math.floor(plotW / 72))
  const labelStep = Math.max(1, Math.ceil(n / maxLabels))

  const endYs = shown.map(({ item }) => {
    const at = lastIndexOfValue(item.values)
    const value = at === null ? null : item.values[at]
    return isNumber(value) ? y(value) : null
  })
  const labelled = endYs.flatMap((value, i) => (value === null ? [] : [{ value, i }]))
  const spread = direct
    ? spreadLabels(
        labelled.map((entry) => entry.value),
        14,
        top + 6,
        top + plotH - 4
      )
    : []

  const empty = n === 0 || numbers.length === 0
  const chart = (
    <div ref={measure} className="relative w-full">
      {empty ? (
        <p className="py-10 text-center text-sm text-muted-foreground">No data to show.</p>
      ) : width === 0 ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <div
          {...bind}
          role="group"
          aria-label={`${title}. Use the left and right arrow keys to read each value.`}
          className="focus-ring relative touch-pan-y rounded-sm"
          style={{ height }}
        >
          <svg
            width={width}
            height={height}
            viewBox={`0 0 ${width} ${height}`}
            aria-hidden="true"
            className="block"
          >
            {scale.ticks.map((tick, i) => (
              <g key={tick}>
                <line
                  x1={left}
                  x2={left + plotW}
                  y1={y(tick)}
                  y2={y(tick)}
                  stroke={tick === 0 || i === 0 ? "var(--border-strong)" : "var(--border)"}
                  strokeWidth={1}
                />
                <text
                  x={left - 8}
                  y={y(tick)}
                  textAnchor="end"
                  dominantBaseline="middle"
                  className="fill-muted-foreground tabular-nums"
                  style={{ fontSize: 11 }}
                >
                  {yTexts[i]}
                </text>
              </g>
            ))}
            {labels.map((label, i) =>
              (n - 1 - i) % labelStep === 0 ? (
                <text
                  key={`${label}-${i}`}
                  x={x(i)}
                  y={top + plotH + 18}
                  textAnchor={i === n - 1 && right < 40 ? "end" : "middle"}
                  className="fill-muted-foreground"
                  style={{ fontSize: 11 }}
                >
                  {label}
                </text>
              ) : null
            )}
            {area && shown.length === 1
              ? shown.map(({ item, index }) => {
                  const first = item.values.findIndex(isNumber)
                  const last = lastIndexOfValue(item.values)
                  if (first < 0 || last === null || item.values.slice(first, last + 1).some((v) => !isNumber(v))) {
                    return null
                  }
                  return (
                    <path
                      key={item.id}
                      d={`${linePath(item.values, x, y)}L${x(last)},${y(scale.min)}L${x(first)},${y(scale.min)}Z`}
                      fill={colorOf(index)}
                      fillOpacity={0.1}
                    />
                  )
                })
              : null}
            {shown.map(({ item, index }) => (
              <path
                key={item.id}
                d={linePath(item.values, x, y)}
                fill="none"
                stroke={colorOf(index)}
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))}
            {active !== null ? (
              <line
                x1={x(active)}
                x2={x(active)}
                y1={top}
                y2={top + plotH}
                stroke="var(--border-strong)"
                strokeWidth={1}
              />
            ) : null}
            {shown.map(({ item, index }) => {
              const at = active ?? lastIndexOfValue(item.values)
              const value = at === null ? null : item.values[at]
              if (at === null || !isNumber(value)) return null
              return (
                <circle
                  key={item.id}
                  cx={x(at)}
                  cy={y(value)}
                  r={5}
                  fill={colorOf(index)}
                  stroke="var(--card)"
                  strokeWidth={2}
                />
              )
            })}
            {direct
              ? labelled.map((entry, k) => {
                  const shownItem = shown[entry.i]
                  if (!shownItem) return null
                  const text = shownItem.item.label
                  return (
                    <text
                      key={shownItem.item.id}
                      x={left + plotW + 12}
                      y={spread[k] ?? entry.value}
                      dominantBaseline="middle"
                      className="fill-foreground"
                      style={{ fontSize: 11 }}
                    >
                      {text.length > 16 ? `${text.slice(0, 15)}…` : text}
                    </text>
                  )
                })
              : null}
          </svg>
          {active !== null ? (
            <ChartTooltip
              x={x(active)}
              top={top + 4}
              containerWidth={width}
              title={labels[active] ?? ""}
              rows={rows}
            />
          ) : null}
          <div role="status" aria-live="polite" className="sr-only">
            {announcement}
          </div>
        </div>
      )}
    </div>
  )

  return (
    <ChartShell
      title={title}
      description={description}
      unit={unit}
      className={className}
      legend={<Legend series={series} hidden={hidden} onToggle={toggle} />}
      view={view}
      onView={setView}
      chart={chart}
      table={
        <DataTable
          caption={title}
          labelHeader={labelHeader}
          labels={labels}
          series={series}
          format={tipFormat}
          visible={view === "table"}
        />
      }
      note={
        !zero && scale.min > 0
          ? `The vertical axis starts at ${axisFormat(scale.min)}, not zero.`
          : undefined
      }
    />
  )
}

/* ------------------------------------------------------------------ */
/* Bar chart                                                           */

function BarChart({
  title,
  description,
  labels,
  series,
  stacked = false,
  format,
  unit,
  valueLabel,
  focusIndex,
  labelHeader = "Category",
  className,
}: {
  title: string
  description?: string
  labels: readonly string[]
  series: readonly ChartSeries[]
  /** Stack the series (values must be non-negative). */
  stacked?: boolean
  format?: (value: number) => string
  unit?: string
  /** Which number to print on the chart. Default: the maximum for one series, none otherwise. */
  valueLabel?: "max" | "last" | "none"
  /** One series only: draw this category in the accent and the rest in context grey. */
  focusIndex?: number
  labelHeader?: string
  className?: string
}) {
  const [hidden, toggle] = useSeriesToggle(series)
  const [view, setView] = React.useState<"chart" | "table">("chart")
  const [measure, width] = useWidth()
  const n = labels.length
  const labelMode = valueLabel ?? (series.length === 1 ? "max" : "none")

  const shown = series
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => !hidden.has(item.id))
  const totals = labels.map((_, c) =>
    shown.reduce((sum, { item }) => {
      const value = item.values[c]
      return isNumber(value) && value > 0 ? sum + value : sum
    }, 0)
  )
  const numbers = shown.flatMap(({ item }) => item.values.filter(isNumber))
  const scale = niceScale(
    stacked ? 0 : Math.min(0, ...numbers),
    stacked ? Math.max(0, ...totals) : Math.max(0, ...numbers)
  )
  const axisFormat = format ?? ((value: number) => COMPACT.format(value))
  const tipFormat = format ?? ((value: number) => FULL.format(value))
  const yTexts = scale.ticks.map(axisFormat)

  const top = labelMode === "none" ? 12 : 26
  const bottom = 28
  const left = Math.ceil(Math.max(...yTexts.map((text) => text.length)) * 6.5) + 12
  const right = 14
  const plotW = Math.max(0, width - left - right)
  const plotH = clamp(Math.round(plotW * 0.45), 160, 300)
  const height = plotH + top + bottom
  const span = scale.max - scale.min
  const y = (value: number) => top + plotH * (1 - (value - scale.min) / span)
  const y0 = y(0)

  const band = n > 0 ? plotW / n : 0
  const k = stacked ? 1 : Math.max(1, shown.length)
  const gap = 2
  const barW = clamp(Math.floor((band * 0.72 - (k - 1) * gap) / k), 2, 24)
  const groupW = k * barW + (k - 1) * gap
  const groupX = (c: number) => left + c * band + (band - groupW) / 2

  const single = series.length === 1
  const colorOf = (index: number, c: number) =>
    single
      ? focusIndex === undefined || focusIndex === c
        ? "var(--chart-focus)"
        : "var(--chart-context)"
      : seriesColor(index)

  const { active, bind } = usePlotCursor(n, (offsetX) => Math.floor((offsetX - left) / (band || 1)))

  const rows: TipRow[] =
    active === null
      ? []
      : [
          ...shown.map(({ item, index }) => {
            const value = item.values[active]
            return {
              color: colorOf(index, active),
              label: item.label,
              value: isNumber(value) ? tipFormat(value) : "No data",
            }
          }),
          ...(stacked && shown.length > 1
            ? [{ label: "Total", value: tipFormat(totals[active] ?? 0), strong: true }]
            : []),
        ]
  const announcement =
    active === null
      ? ""
      : `${labels[active] ?? ""}: ${rows.map((row) => `${row.label} ${row.value}`).join(", ")}`

  // The one number worth printing.
  let target: { cx: number; yTop: number; value: number } | null = null
  if (labelMode !== "none" && n > 0) {
    if (stacked || shown.length === 1) {
      const pick = (c: number) => (stacked ? (totals[c] ?? 0) : (shown[0]?.item.values[c] ?? null))
      let chosen = labelMode === "last" ? n - 1 : 0
      if (labelMode === "max") {
        for (let c = 0; c < n; c++) {
          if ((pick(c) ?? -Infinity) > (pick(chosen) ?? -Infinity)) chosen = c
        }
      }
      const value = pick(chosen)
      if (isNumber(value)) target = { cx: groupX(chosen) + groupW / 2, yTop: y(value), value }
    } else {
      let best: { c: number; s: number; value: number } | null = null
      for (let c = 0; c < n; c++) {
        shown.forEach(({ item }, s) => {
          const value = item.values[c]
          if (isNumber(value) && (best === null || value > best.value)) best = { c, s, value }
        })
      }
      const found = best as { c: number; s: number; value: number } | null
      if (found) {
        target = {
          cx: groupX(found.c) + found.s * (barW + gap) + barW / 2,
          yTop: y(found.value),
          value: found.value,
        }
      }
    }
  }

  const maxLabels = Math.max(2, Math.floor(plotW / 56))
  const labelStep = Math.max(1, Math.ceil(n / maxLabels))
  const empty = n === 0 || numbers.length === 0

  const chart = (
    <div ref={measure} className="relative w-full">
      {empty ? (
        <p className="py-10 text-center text-sm text-muted-foreground">No data to show.</p>
      ) : width === 0 ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <div
          {...bind}
          role="group"
          aria-label={`${title}. Use the left and right arrow keys to read each value.`}
          className="focus-ring relative touch-pan-y rounded-sm"
          style={{ height }}
        >
          <svg
            width={width}
            height={height}
            viewBox={`0 0 ${width} ${height}`}
            aria-hidden="true"
            className="block"
          >
            {active !== null ? (
              <rect
                x={left + active * band}
                y={top}
                width={band}
                height={plotH}
                fill="var(--secondary)"
              />
            ) : null}
            {scale.ticks.map((tick, i) => (
              <g key={tick}>
                <line
                  x1={left}
                  x2={left + plotW}
                  y1={y(tick)}
                  y2={y(tick)}
                  stroke={tick === 0 ? "var(--border-strong)" : "var(--border)"}
                  strokeWidth={1}
                />
                <text
                  x={left - 8}
                  y={y(tick)}
                  textAnchor="end"
                  dominantBaseline="middle"
                  className="fill-muted-foreground tabular-nums"
                  style={{ fontSize: 11 }}
                >
                  {yTexts[i]}
                </text>
              </g>
            ))}
            {labels.map((label, c) =>
              (n - 1 - c) % labelStep === 0 ? (
                <text
                  key={`${label}-${c}`}
                  x={left + (c + 0.5) * band}
                  y={top + plotH + 18}
                  textAnchor="middle"
                  className="fill-muted-foreground"
                  style={{ fontSize: 11 }}
                >
                  {label}
                </text>
              ) : null
            )}
            {labels.map((_, c) => {
              const gx = groupX(c)
              if (stacked) {
                let running = 0
                const parts: { id: string; index: number; from: number; to: number }[] = []
                for (const { item, index } of shown) {
                  const value = item.values[c]
                  if (!isNumber(value) || value <= 0) continue
                  parts.push({ id: item.id, index, from: running, to: running + value })
                  running += value
                }
                return parts.map((part, p) => {
                  const base = y(part.from)
                  const tip = y(part.to)
                  const isTop = p === parts.length - 1
                  return (
                    <path
                      key={`${c}-${part.id}`}
                      d={
                        isTop
                          ? roundedTop(gx, base, barW, Math.max(2, base - tip), 4)
                          : `M${gx},${base}V${tip}H${gx + barW}V${base}Z`
                      }
                      fill={colorOf(part.index, c)}
                      stroke="var(--card)"
                      strokeWidth={2}
                    />
                  )
                })
              }
              return shown.map(({ item, index }, s) => {
                const value = item.values[c]
                if (!isNumber(value)) return null
                const bx = gx + s * (barW + gap)
                const h = Math.max(value === 0 ? 0 : 2, Math.abs(y(value) - y0))
                if (h === 0) return null
                return (
                  <path
                    key={`${c}-${item.id}`}
                    d={value >= 0 ? roundedTop(bx, y0, barW, h, 4) : roundedBottom(bx, y0, barW, h, 4)}
                    fill={colorOf(index, c)}
                  />
                )
              })
            })}
            {target ? (
              <text
                x={target.cx}
                y={target.yTop - 8}
                textAnchor="middle"
                className="fill-foreground font-medium tabular-nums"
                style={{ fontSize: 11 }}
              >
                {tipFormat(target.value)}
              </text>
            ) : null}
          </svg>
          {active !== null ? (
            <ChartTooltip
              x={left + (active + 0.5) * band}
              top={top + 4}
              containerWidth={width}
              title={labels[active] ?? ""}
              rows={rows}
            />
          ) : null}
          <div role="status" aria-live="polite" className="sr-only">
            {announcement}
          </div>
        </div>
      )}
    </div>
  )

  return (
    <ChartShell
      title={title}
      description={description}
      unit={unit}
      className={className}
      legend={<Legend series={series} hidden={hidden} onToggle={toggle} />}
      view={view}
      onView={setView}
      chart={chart}
      table={
        <DataTable
          caption={title}
          labelHeader={labelHeader}
          labels={labels}
          series={series}
          format={tipFormat}
          visible={view === "table"}
        />
      }
    />
  )
}

/* ------------------------------------------------------------------ */
/* Ranked bars, sparkline, metric tile                                  */

/** A sorted horizontal bar list: long names stay readable and every value is printed. */
function RankedBars({
  label,
  items,
  format,
  max,
  limit,
  className,
}: {
  /** Accessible name of the list. */
  label: string
  items: readonly { id: string; label: string; value: number }[]
  format?: (value: number) => string
  /** Scale ceiling; defaults to the largest value. */
  max?: number
  limit?: number
  className?: string
}) {
  const sorted = [...items].sort((a, b) => b.value - a.value).slice(0, limit ?? items.length)
  const ceiling = max ?? Math.max(1, ...sorted.map((item) => item.value))
  const print = format ?? ((value: number) => FULL.format(value))
  return (
    <ol aria-label={label} data-slot="ranked-bars" className={cn("flex flex-col gap-2", className)}>
      {sorted.map((item) => (
        <li
          key={item.id}
          className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-3 text-sm"
        >
          <span className="truncate" title={item.label}>
            {item.label}
          </span>
          <span aria-hidden="true" className="h-2 rounded-e-[4px] bg-secondary">
            <span
              className="block h-full rounded-e-[4px] bg-chart-focus"
              style={{ width: `${clamp((item.value / ceiling) * 100, 2, 100)}%` }}
            />
          </span>
          <span className="font-medium tabular-nums">{print(item.value)}</span>
        </li>
      ))}
    </ol>
  )
}

function Sparkline({
  values,
  label,
  width = 96,
  height = 28,
  className,
}: {
  values: readonly number[]
  /** Gives the sparkline an accessible name; without it the sparkline is decorative. */
  label?: string
  width?: number
  height?: number
  className?: string
}) {
  const points = values.filter(Number.isFinite)
  if (points.length < 2) return null
  const pad = 5 // room for the end marker and its ring
  const min = Math.min(...points)
  const max = Math.max(...points)
  const span = max - min || 1
  const x = (i: number) => pad + (i * (width - 2 * pad)) / (points.length - 1)
  const y = (value: number) => pad + (height - 2 * pad) * (1 - (value - min) / span)
  const d = points.map((value, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(value).toFixed(1)}`).join("")
  const last = points[points.length - 1] ?? 0
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("shrink-0 overflow-visible", className)}
    >
      <path
        d={d}
        fill="none"
        stroke="var(--chart-focus)"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx={x(points.length - 1)}
        cy={y(last)}
        r={4}
        fill="var(--chart-focus)"
        stroke="var(--card)"
        strokeWidth={2}
      />
    </svg>
  )
}

/**
 * The stat tile: label, value, change and a small trend. The change is judged against what is
 * GOOD for this metric (`goodWhen`): fewer open incidents going down is good, so a drop is not
 * automatically "bad". Direction is always carried by an arrow and the sign, never by colour
 * alone; "bad" uses the amber warning tone, since red is reserved for destruction.
 */
function MetricCard({
  label,
  value,
  delta,
  deltaLabel = "vs previous period",
  goodWhen = "up",
  spark,
  sparkLabel,
  loading = false,
  footnote,
  className,
}: {
  label: string
  /** Already formatted: "1,284", "4m 12s". */
  value: React.ReactNode
  /** Fractional change: 0.123 means +12.3%. */
  delta?: number | null
  deltaLabel?: string
  goodWhen?: "up" | "down" | "neutral"
  spark?: readonly number[]
  sparkLabel?: string
  loading?: boolean
  footnote?: React.ReactNode
  className?: string
}) {
  if (loading) {
    return (
      <div
        data-slot="metric-card"
        aria-busy="true"
        className={cn("flex flex-col gap-3 rounded-card border border-border bg-card p-4", className)}
      >
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-6 w-full" />
      </div>
    )
  }

  const direction =
    delta === null || delta === undefined ? null : delta > 0 ? "up" : delta < 0 ? "down" : "flat"
  const tone =
    direction === null || direction === "flat" || goodWhen === "neutral"
      ? "neutral"
      : direction === goodWhen
        ? "good"
        : "bad"
  const Icon = direction === "up" ? ArrowUpRightIcon : direction === "down" ? ArrowDownRightIcon : MinusIcon
  const percent = delta === null || delta === undefined ? "" : `${(Math.abs(delta) * 100).toFixed(1)}%`

  return (
    <div
      data-slot="metric-card"
      className={cn("flex flex-col gap-2 rounded-card border border-border bg-card p-4", className)}
    >
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      <div className="flex items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          {direction ? (
            <p className="flex flex-wrap items-center gap-x-1.5 text-xs">
              <span
                className={cn(
                  "inline-flex items-center gap-0.5 font-medium tabular-nums",
                  tone === "good" && "text-success",
                  tone === "bad" && "text-warning",
                  tone === "neutral" && "text-muted-foreground"
                )}
              >
                <Icon aria-hidden="true" className="size-3.5" />
                <span className="sr-only">
                  {direction === "up" ? "Up " : direction === "down" ? "Down " : ""}
                </span>
                {direction === "flat" ? "No change" : `${direction === "up" ? "+" : "−"}${percent}`}
              </span>
              <span className="text-muted-foreground">{deltaLabel}</span>
            </p>
          ) : null}
          {footnote ? <p className="text-xs text-muted-foreground">{footnote}</p> : null}
        </div>
        {spark ? <Sparkline values={spark} label={sparkLabel} /> : null}
      </div>
    </div>
  )
}

export { LineChart, BarChart, RankedBars, Sparkline, MetricCard, ChartTooltip, niceScale, seriesColor }
export type { ChartSeries }
