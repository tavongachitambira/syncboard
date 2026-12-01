"use client"

import { useState } from "react"
import { BellIcon, CheckIcon, SearchIcon } from "lucide-react"
import { IncidentStatus, Severity } from "@workspace/shared"

import { Button } from "@components/button"
import { Input } from "@components/input"
import { SeverityBadge, StatusBadge } from "@components/status"
import { DemoLabel, DemoRow, PatternBlock, PatternGroup } from "../pattern-block"

const SURFACES = [
  { name: "background", className: "bg-background" },
  { name: "card", className: "bg-card" },
  { name: "secondary", className: "bg-secondary" },
  { name: "popover", className: "bg-popover" },
] as const

const TYPE_SCALE = [
  { className: "text-2xs", use: "Meta, timestamps (11px)" },
  { className: "text-xs", use: "Captions, badges (12px)" },
  { className: "text-sm", use: "Body, rows, controls (13px)" },
  { className: "text-base", use: "Inputs on touch, long prose (16px)" },
  { className: "text-lg", use: "Section titles (19px)" },
  { className: "text-xl", use: "Page titles (23px)" },
  { className: "text-2xl", use: "Marketing sub-heads (26px)" },
] as const

const RADII = [
  { name: "tooltip", className: "rounded-tooltip" },
  { name: "control", className: "rounded-control" },
  { name: "item", className: "rounded-item" },
  { name: "card", className: "rounded-card" },
  { name: "panel", className: "rounded-panel" },
  { name: "dialog", className: "rounded-dialog" },
] as const

const SHADOWS = [
  { name: "rest", className: "shadow-rest" },
  { name: "lift", className: "shadow-lift" },
  { name: "overlay", className: "shadow-overlay" },
  { name: "dialog", className: "shadow-dialog" },
  { name: "glow", className: "shadow-glow" },
] as const

function MotionCell({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex h-20 flex-col items-center justify-center gap-2 rounded-card border border-border bg-background">
      <div className="flex h-8 items-center">{children}</div>
      <span className="text-2xs text-muted-foreground">{label}</span>
    </div>
  )
}

function MotionDemo() {
  const [run, setRun] = useState(0)
  return (
    <>
      <DemoRow>
        <Button variant="outline" size="sm" onClick={() => setRun((n) => n + 1)}>
          Replay
        </Button>
        <DemoLabel>All of it stops under reduced motion.</DemoLabel>
      </DemoRow>
      <div key={run} className="grid grid-cols-2 gap-within sm:grid-cols-3 lg:grid-cols-6">
        <MotionCell label="pop">
          <span className="grid size-7 animate-pop place-items-center rounded-full bg-primary text-primary-foreground">
            <CheckIcon className="size-4" />
          </span>
        </MotionCell>
        <MotionCell label="attention">
          <span className="animate-attention grid size-7 place-items-center rounded-full bg-secondary">
            <BellIcon className="size-4" />
          </span>
        </MotionCell>
        <MotionCell label="shake (error)">
          <span className="animate-shake inline-block h-7 w-16 rounded-control border border-destructive bg-card" />
        </MotionCell>
        <MotionCell label="pulse ring (live)">
          <span className="relative grid size-3 place-items-center">
            <span className="animate-pulse-ring absolute inset-0 rounded-full bg-primary" />
            <span className="relative size-2 rounded-full bg-primary" />
          </span>
        </MotionCell>
        <MotionCell label="typing dots">
          <span className="flex gap-1" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <span
                key={i}
                className="animate-typing-dot size-1.5 rounded-full bg-muted-foreground"
                style={{ animationDelay: `${i * 150}ms` }}
              />
            ))}
          </span>
        </MotionCell>
        <MotionCell label="draw (success)">
          <svg
            viewBox="0 0 24 24"
            className="size-8 text-success"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M5 12l5 5 9-10" pathLength={1} strokeDasharray={1} className="animate-draw" />
          </svg>
        </MotionCell>
      </div>
    </>
  )
}

export function Foundations() {
  return (
    <PatternGroup
      id="foundations"
      title="Foundations"
      description="Tokens the rest of the kit is built from. Nothing below uses a raw colour, radius or shadow."
    >
      <PatternBlock
        id="surfaces"
        title="Surface ladder and hairlines"
        note="Depth comes from lightness steps and one-pixel borders, not from shadows. Each step up the ladder is a step toward the person."
      >
        <div className="grid grid-cols-2 gap-within sm:grid-cols-4">
          {SURFACES.map((surface) => (
            <div
              key={surface.name}
              className={`${surface.className} flex h-20 items-end rounded-card border border-border p-2 text-xs`}
            >
              {surface.name}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-within">
          <div className="rounded-card border border-border bg-card p-3 text-xs">border-border (rows, dividers)</div>
          <div className="rounded-card border border-border-strong bg-card p-3 text-xs">border-border-strong (controls)</div>
        </div>
      </PatternBlock>

      <PatternBlock
        id="accent-status"
        title="One accent, reserved status colours"
        note="Teal marks what is selected, primary or focused. Red is only for destruction. Urgency and state always carry a glyph and a label, never colour alone."
      >
        <DemoRow>
          <Button>Primary action</Button>
          <Button variant="outline">Secondary</Button>
          <Button variant="destructive">Delete</Button>
        </DemoRow>
        <DemoLabel>Severity</DemoLabel>
        <DemoRow className="gap-4">
          {Object.values(Severity).map((severity) => (
            <SeverityBadge key={severity} severity={severity} />
          ))}
        </DemoRow>
        <DemoLabel>Status</DemoLabel>
        <DemoRow className="gap-4">
          {Object.values(IncidentStatus).map((status) => (
            <StatusBadge key={status} status={status} />
          ))}
        </DemoRow>
      </PatternBlock>

      <PatternBlock
        id="type-scale"
        title="Type scale"
        note="Dense 13px body on a 4px grid. 16px on inputs so touch browsers never zoom."
      >
        <div className="flex flex-col gap-2">
          {TYPE_SCALE.map((row) => (
            <div key={row.className} className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5">
              <span className={`${row.className} font-medium`}>The quick brown fox</span>
              <span className="text-xs text-muted-foreground">
                {row.className} · {row.use}
              </span>
            </div>
          ))}
        </div>
      </PatternBlock>

      <PatternBlock
        id="radius-elevation"
        title="Radius by role, elevation by distance"
        note="Radius follows what the thing is (control, card, dialog). Shadow follows how far it floats above the page."
      >
        <div className="grid grid-cols-3 gap-within sm:grid-cols-6">
          {RADII.map((radius) => (
            <div
              key={radius.name}
              className={`${radius.className} grid h-14 place-items-center border border-border-strong bg-secondary text-xs`}
            >
              {radius.name}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-within sm:grid-cols-5">
          {SHADOWS.map((shadow) => (
            <div
              key={shadow.name}
              className={`${shadow.className} grid h-14 place-items-center rounded-card border border-border bg-popover text-xs`}
            >
              {shadow.name}
            </div>
          ))}
        </div>
      </PatternBlock>

      <PatternBlock
        id="proximity"
        title="Proximity"
        note="Related things sit 12px apart; unrelated groups sit 40px apart. Spacing does the grouping before borders have to."
      >
        <div className="flex flex-col gap-between">
          <div className="flex flex-col gap-within">
            <p className="text-sm font-medium">Within a group (12px)</p>
            <Input aria-label="Example" placeholder="Label and field belong together" />
          </div>
          <div className="flex flex-col gap-within">
            <p className="text-sm font-medium">Between groups (40px)</p>
            <Input aria-label="Another example" placeholder="A different group starts here" />
          </div>
        </div>
      </PatternBlock>

      <PatternBlock
        id="motion"
        title="Motion tokens"
        note="Motion answers an action or shows liveness. Durations: 80 / 120 / 180 / 240ms; exits are faster than entrances."
      >
        <MotionDemo />
      </PatternBlock>

      <PatternBlock
        id="focus-ring"
        title="Focus ring and touch targets"
        note="Press Tab. Every control shows the same two-pixel ring; controls are 44px on touch."
      >
        <DemoRow>
          <Button>Button</Button>
          <Button variant="outline">Outline</Button>
          <div className="w-56">
            <Input aria-label="Search" placeholder="Search" />
          </div>
          <Button variant="ghost" size="icon" aria-label="Search">
            <SearchIcon />
          </Button>
          <a href="#focus-ring" className="focus-ring rounded-item px-1 text-sm text-link underline underline-offset-2">
            A text link
          </a>
        </DemoRow>
        <DemoRow className="gap-4">
          <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
            <SearchIcon className="size-3.5" /> 14px inline
          </span>
          <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
            <SearchIcon className="size-4" /> 16px controls
          </span>
          <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
            <SearchIcon className="size-5" /> 20px empty states
          </span>
        </DemoRow>
      </PatternBlock>
    </PatternGroup>
  )
}
