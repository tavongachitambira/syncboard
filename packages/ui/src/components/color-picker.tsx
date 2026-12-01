"use client"

import * as React from "react"
import { RadioGroup as RadioGroupPrimitive } from "radix-ui"
import { CheckIcon, ChevronDownIcon, PipetteIcon, TriangleAlertIcon } from "lucide-react"

import { cn } from "@workspace/ui/lib/utils"
import {
  contrastRatio,
  describeContrast,
  hexToHsv,
  hsvToHex,
  normalizeHex,
  readableOn,
  type Hsv,
} from "@workspace/ui/lib/color"
import { Button } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"
import { Popover, PopoverContent, PopoverTrigger } from "@workspace/ui/components/popover"

/*
 * Colour picker.
 *  - Presets first: most people want "a blue", not a hex code. Swatches are named (the name is
 *    the accessible label, so colour is never the only way to tell them apart) and the chosen
 *    one carries a check, not just a ring.
 *  - Custom colours via a saturation/brightness area, a hue slider and a hex field. The two
 *    sliders are real keyboard controls (arrows, Shift for big steps, Page/Home/End) and the
 *    hex field is always there as the exact, typeable alternative.
 *  - The hex field validates while you type but only commits a complete colour, so typing
 *    "#1a7f74" never jumps through "#11aa77".
 *  - When the colour will sit on something (`against`), the contrast is stated in words and
 *    numbers: "4.6:1 on white. Passes AA for text".
 *  - Recently used custom colours are remembered per browser; an eyedropper appears where the
 *    browser has one.
 */

type ColorSwatch = { value: string; name: string }

const DEFAULT_SWATCHES: readonly ColorSwatch[] = [
  { value: "#257de0", name: "Blue" },
  { value: "#6a4ce2", name: "Violet" },
  { value: "#d16592", name: "Magenta" },
  { value: "#dc3c3d", name: "Red" },
  { value: "#e2621a", name: "Orange" },
  { value: "#b67e12", name: "Amber" },
  { value: "#008a17", name: "Green" },
  { value: "#097974", name: "Teal" },
  { value: "#179b7d", name: "Aqua" },
  { value: "#3b4650", name: "Slate" },
  { value: "#666666", name: "Gray" },
  { value: "#191919", name: "Black" },
]

const RECENT_KEY = "syncboard:recent-colors"
const MAX_RECENT = 8

const clamp01 = (value: number) => Math.min(1, Math.max(0, value))

function readRecent(key: string): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]")
    return Array.isArray(parsed)
      ? parsed
          .filter((item): item is string => typeof item === "string" && normalizeHex(item) !== null)
          .slice(0, MAX_RECENT)
      : []
  } catch {
    return []
  }
}

function writeRecent(key: string, colors: string[]) {
  try {
    window.localStorage.setItem(key, JSON.stringify(colors))
  } catch {
    // Storage blocked: recents are a convenience only.
  }
}

/** Saturation (left to right) and brightness (bottom to top). Pointer and keyboard. */
function SaturationArea({ hsv, onChange }: { hsv: Hsv; onChange: (next: Hsv) => void }) {
  const areaRef = React.useRef<HTMLDivElement>(null)
  const active = React.useRef(false)

  function fromPointer(event: React.PointerEvent<HTMLDivElement>) {
    const box = areaRef.current?.getBoundingClientRect()
    if (!box || box.width === 0 || box.height === 0) return
    onChange({
      h: hsv.h,
      s: clamp01((event.clientX - box.left) / box.width),
      v: 1 - clamp01((event.clientY - box.top) / box.height),
    })
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 0.1 : 0.01
    let s = hsv.s
    let v = hsv.v
    switch (event.key) {
      case "ArrowLeft":
        s -= step
        break
      case "ArrowRight":
        s += step
        break
      case "ArrowUp":
        v += step
        break
      case "ArrowDown":
        v -= step
        break
      case "PageUp":
        v += 0.1
        break
      case "PageDown":
        v -= 0.1
        break
      case "Home":
        s = 0
        break
      case "End":
        s = 1
        break
      default:
        return
    }
    event.preventDefault()
    onChange({ h: hsv.h, s: clamp01(s), v: clamp01(v) })
  }

  const saturation = Math.round(hsv.s * 100)
  const brightness = Math.round(hsv.v * 100)
  return (
    <div
      ref={areaRef}
      role="slider"
      tabIndex={0}
      aria-label="Saturation and brightness"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={saturation}
      aria-valuetext={`Saturation ${saturation} percent, brightness ${brightness} percent`}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        active.current = true
        fromPointer(event)
      }}
      onPointerMove={(event) => {
        if (active.current) fromPointer(event)
      }}
      onPointerUp={() => {
        active.current = false
      }}
      onPointerCancel={() => {
        active.current = false
      }}
      onKeyDown={onKeyDown}
      className="focus-ring relative h-36 w-full touch-none rounded-control pointer-coarse:h-44"
      style={{
        backgroundColor: hsvToHex({ h: hsv.h, s: 1, v: 1 }),
        backgroundImage:
          "linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, transparent)",
      }}
    >
      {/* Physical left/top: these are pointer coordinates inside a gradient that never mirrors. */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-overlay"
        style={{
          left: `${hsv.s * 100}%`,
          top: `${(1 - hsv.v) * 100}%`,
          backgroundColor: hsvToHex(hsv),
        }}
      />
    </div>
  )
}

function HueSlider({ hue, onChange }: { hue: number; onChange: (hue: number) => void }) {
  const trackRef = React.useRef<HTMLDivElement>(null)
  const active = React.useRef(false)

  function fromPointer(event: React.PointerEvent<HTMLDivElement>) {
    const box = trackRef.current?.getBoundingClientRect()
    if (!box || box.width === 0) return
    onChange(clamp01((event.clientX - box.left) / box.width) * 360)
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 10 : 1
    let next = hue
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowDown":
        next -= step
        break
      case "ArrowRight":
      case "ArrowUp":
        next += step
        break
      case "PageDown":
        next -= 30
        break
      case "PageUp":
        next += 30
        break
      case "Home":
        next = 0
        break
      case "End":
        next = 360
        break
      default:
        return
    }
    event.preventDefault()
    onChange(Math.min(360, Math.max(0, next)))
  }

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label="Hue"
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuenow={Math.round(hue)}
      aria-valuetext={`${Math.round(hue)} degrees`}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        active.current = true
        fromPointer(event)
      }}
      onPointerMove={(event) => {
        if (active.current) fromPointer(event)
      }}
      onPointerUp={() => {
        active.current = false
      }}
      onPointerCancel={() => {
        active.current = false
      }}
      onKeyDown={onKeyDown}
      className="focus-ring relative h-3 w-full touch-none rounded-full pointer-coarse:h-5"
      style={{
        backgroundImage: "linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)",
      }}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-overlay"
        style={{ left: `${(hue / 360) * 100}%`, backgroundColor: hsvToHex({ h: hue, s: 1, v: 1 }) }}
      />
    </div>
  )
}

type EyeDropperConstructor = new () => { open: () => Promise<{ sRGBHex: string }> }

function ColorPicker({
  value,
  onChange,
  label,
  swatches = DEFAULT_SWATCHES,
  against = "#ffffff",
  againstLabel = "white",
  allowCustom = true,
  recentKey = RECENT_KEY,
  disabled,
  className,
  id,
}: {
  /** "#rrggbb" */
  value: string
  onChange: (value: string) => void
  /** What this colour is for: "Label colour". Used as the accessible name. */
  label: string
  swatches?: readonly ColorSwatch[]
  /** Background the colour will sit on; enables the contrast readout. */
  against?: string | null
  againstLabel?: string
  allowCustom?: boolean
  recentKey?: string
  disabled?: boolean
  className?: string
  id?: string
}) {
  const normalized = normalizeHex(value) ?? "#000000"
  const [open, setOpen] = React.useState(false)
  const [hsv, setHsv] = React.useState(() => hexToHsv(normalized))
  const [draft, setDraft] = React.useState(normalized)
  const [seen, setSeen] = React.useState(normalized)
  const [recent, setRecent] = React.useState<string[]>([])
  const hexId = React.useId()
  const errorId = React.useId()

  // The value can change from outside (undo, reset): follow it, but keep the hue the person
  // chose when the new colour is the same one the controls already describe.
  if (normalized !== seen) {
    setSeen(normalized)
    setDraft(normalized)
    if (hsvToHex(hsv) !== normalized) setHsv(hexToHsv(normalized))
  }

  function commit(next: Hsv) {
    const hex = hsvToHex(next)
    setHsv(next)
    setSeen(hex)
    setDraft(hex)
    onChange(hex)
  }

  function commitHex(hex: string) {
    setHsv(hexToHsv(hex))
    setSeen(hex)
    setDraft(hex)
    onChange(hex)
  }

  function onDraft(text: string, final: boolean) {
    setDraft(text)
    const hex = normalizeHex(text)
    const complete = /^#?[0-9a-f]{6}$/i.test(text.trim())
    if (hex && (complete || final)) {
      setHsv(hexToHsv(hex))
      setSeen(hex)
      onChange(hex)
      if (final) setDraft(hex)
    }
  }

  function onOpenChange(next: boolean) {
    setOpen(next)
    if (next) {
      setRecent(readRecent(recentKey))
      return
    }
    if (!swatches.some((swatch) => swatch.value === normalized)) {
      writeRecent(
        recentKey,
        [normalized, ...readRecent(recentKey).filter((color) => color !== normalized)].slice(
          0,
          MAX_RECENT
        )
      )
    }
  }

  async function pickFromScreen() {
    const Dropper = (window as unknown as { EyeDropper?: EyeDropperConstructor }).EyeDropper
    if (!Dropper) return
    try {
      const picked = await new Dropper().open()
      const hex = normalizeHex(picked.sRGBHex)
      if (hex) commitHex(hex)
    } catch {
      // Cancelled with Escape: nothing to do.
    }
  }

  const named = swatches.find((swatch) => swatch.value === normalized)
  const invalid = draft.trim() !== "" && normalizeHex(draft) === null
  const canPick = typeof window !== "undefined" && "EyeDropper" in window
  const ratio = against ? contrastRatio(normalized, against) : null
  const verdict = ratio === null ? null : describeContrast(ratio)

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          variant="outline"
          disabled={disabled}
          aria-label={`${label}: ${named?.name ?? normalized}`}
          className={cn("justify-start gap-2", className)}
        >
          <span
            aria-hidden="true"
            className="size-4 shrink-0 rounded-sm border border-foreground/20"
            style={{ backgroundColor: normalized }}
          />
          <span className="font-mono text-xs uppercase">{normalized}</span>
          <ChevronDownIcon data-icon="inline-end" className="ms-auto" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-64 flex-col gap-3 p-3 pointer-coarse:w-72">
        <RadioGroupPrimitive.Root
          value={named ? named.value : ""}
          onValueChange={commitHex}
          aria-label={`${label} presets`}
          className="grid grid-cols-6 gap-2 pointer-coarse:gap-1.5"
        >
          {swatches.map((swatch) => (
            <RadioGroupPrimitive.Item
              key={swatch.value}
              value={swatch.value}
              aria-label={swatch.name}
              title={swatch.name}
              className="focus-ring relative grid size-8 place-items-center justify-self-center rounded-full border border-foreground/15 pointer-coarse:size-11"
              style={{ backgroundColor: swatch.value }}
            >
              <RadioGroupPrimitive.Indicator>
                <CheckIcon className="size-4" style={{ color: readableOn(swatch.value, 3) }} />
              </RadioGroupPrimitive.Indicator>
            </RadioGroupPrimitive.Item>
          ))}
        </RadioGroupPrimitive.Root>

        {allowCustom ? (
          <>
            <SaturationArea hsv={hsv} onChange={commit} />
            <HueSlider hue={hsv.h} onChange={(hue) => commit({ ...hsv, h: hue })} />
            <div className="flex items-center gap-2">
              <label htmlFor={hexId} className="sr-only">
                Hex colour
              </label>
              <Input
                id={hexId}
                value={draft}
                maxLength={7}
                spellCheck={false}
                autoComplete="off"
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                className="font-mono uppercase"
                onChange={(event) => onDraft(event.target.value, false)}
                onBlur={(event) => onDraft(event.target.value, true)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") onDraft(event.currentTarget.value, true)
                }}
              />
              {canPick ? (
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Pick a colour from the screen"
                  onClick={() => void pickFromScreen()}
                >
                  <PipetteIcon />
                </Button>
              ) : null}
            </div>
            {invalid ? (
              <p id={errorId} role="alert" className="text-xs text-foreground">
                Use 3 or 6 hex digits, like #1a7f74.
              </p>
            ) : null}
          </>
        ) : null}

        {verdict && ratio !== null ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {verdict.ok ? (
              <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-success" />
            ) : (
              <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0 text-warning" />
            )}
            <span>
              <span className="tabular-nums">{ratio.toFixed(1)}:1</span> on {againstLabel}.{" "}
              {verdict.label}.
            </span>
          </p>
        ) : null}

        {recent.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <p className="text-xs text-muted-foreground">Recent</p>
            <div className="flex flex-wrap gap-2">
              {recent.map((color) => (
                <button
                  key={color}
                  type="button"
                  aria-label={`Use ${color}`}
                  title={color}
                  onClick={() => commitHex(color)}
                  className="focus-ring hit-area size-6 rounded-full border border-foreground/15"
                  style={{ backgroundColor: color }}
                />
              ))}
            </div>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

export { ColorPicker, DEFAULT_SWATCHES }
export type { ColorSwatch }
