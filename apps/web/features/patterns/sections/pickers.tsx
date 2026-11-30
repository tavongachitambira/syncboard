"use client"

import { useState } from "react"
import { UserIcon } from "lucide-react"
import type { DateRange } from "@workspace/ui/lib/date"

import { ColorPicker } from "@components/color-picker"
import { Combobox, MultiCombobox } from "@components/combobox"
import { DateRangePicker } from "@components/date-range-picker"
import { FileDropzone, UploadQueue, useUploads } from "@components/file-upload"
import { DemoLabel, PatternBlock, PatternGroup } from "../pattern-block"

const PEOPLE = [
  { value: "priya", label: "Priya Nair", description: "Platform", icon: <UserIcon /> },
  { value: "tomas", label: "Tomás Ruiz", description: "Payments", icon: <UserIcon /> },
  { value: "amara", label: "Amara Okafor", description: "Search", icon: <UserIcon /> },
  { value: "jun", label: "Jun Park", description: "Mobile", icon: <UserIcon /> },
  { value: "sofia", label: "Sofia Marin", description: "Identity", icon: <UserIcon /> },
  { value: "daniel", label: "Daniel Weiss", description: "Platform", icon: <UserIcon />, disabled: true },
] as const

const SERVICES = [
  { value: "api", label: "API gateway" },
  { value: "checkout", label: "Checkout" },
  { value: "search", label: "Search" },
  { value: "payments", label: "Payments" },
  { value: "notifications", label: "Notifications" },
  { value: "auth", label: "Authentication" },
  { value: "billing", label: "Billing" },
  { value: "mobile", label: "Mobile backend" },
] as const

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))

function ComboboxDemo() {
  const [owner, setOwner] = useState<string | null>("priya")
  const [services, setServices] = useState<string[]>(["checkout"])
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="flex flex-col gap-1.5">
        <span id="owner-label" className="text-sm font-medium">
          Owner
        </span>
        <Combobox
          options={PEOPLE}
          value={owner}
          onValueChange={setOwner}
          placeholder="Choose an owner"
          searchPlaceholder="Search people"
          emptyLabel="No one by that name"
          aria-labelledby="owner-label"
        />
        <DemoLabel>Type to filter; arrows, Home/End and Enter work; unavailable rows stay listed.</DemoLabel>
      </div>
      <div className="flex flex-col gap-1.5">
        <span id="services-label" className="text-sm font-medium">
          Affected services
        </span>
        <MultiCombobox
          options={SERVICES}
          values={services}
          onValuesChange={setServices}
          placeholder="Choose services"
          searchPlaceholder="Search services"
          aria-labelledby="services-label"
        />
        <DemoLabel>Chips can be removed with Backspace; the list keeps its place when you pick.</DemoLabel>
      </div>
    </div>
  )
}

function DateDemo() {
  const [range, setRange] = useState<DateRange>({ from: null, to: null })
  return (
    <div className="flex flex-col gap-2">
      <DateRangePicker label="Reporting period" value={range} onChange={setRange} maxDays={366} />
      <DemoLabel>
        Presets apply at once; typed dates accept your locale’s order; ranges apply on “Apply”.
        On a phone it opens as a bottom sheet.
      </DemoLabel>
    </div>
  )
}

function ColorDemo() {
  const [color, setColor] = useState("#179b7d")
  return (
    <ColorPicker
      label="Service colour"
      value={color}
      onChange={setColor}
      againstLabel="white text"
    />
  )
}

function UploadDemo() {
  const uploads = useUploads({
    accept: ["image/png", "image/jpeg", "application/pdf"],
    maxSize: 5 * 1024 * 1024,
    maxFiles: 5,
    upload: async (file, { onProgress, signal }) => {
      const steps = 12
      for (let step = 1; step <= steps; step += 1) {
        await wait(180)
        if (signal.aborted) throw new DOMException("Cancelled", "AbortError")
        onProgress((file.size * step) / steps)
      }
      if (file.name.toLowerCase().includes("fail")) {
        throw new Error("The server rejected this file.")
      }
    },
  })
  return (
    <div className="flex flex-col gap-3">
      <FileDropzone
        onFiles={(files) => uploads.add(files)}
        accept={uploads.accept}
        maxSize={uploads.maxSize}
        multiple
        hint="PNG, JPG or PDF, up to 5 MB each. Name a file “fail” to see a failed upload."
      />
      <UploadQueue uploads={uploads} />
    </div>
  )
}

export function Pickers() {
  return (
    <PatternGroup
      id="pickers"
      title="Pickers"
      description="Choosing from a list, a range, a colour or a file."
    >
      <PatternBlock id="comboboxes" title="Combobox and multi-select" note="Searchable, keyboard-complete, and honest about why an option is unavailable.">
        <ComboboxDemo />
      </PatternBlock>
      <PatternBlock id="date-range" title="Date range" note="Presets first, typing second, the grid last. Always six rows so the popover never changes height.">
        <DateDemo />
      </PatternBlock>
      <PatternBlock id="color" title="Colour picker" note="Named swatches, a custom area, and a live contrast readout against the text it will sit under.">
        <ColorDemo />
      </PatternBlock>
      <PatternBlock id="uploads" title="File upload" note="Drop, click or paste. Per-file progress with an estimate, cancel and retry, and rejections explained.">
        <UploadDemo />
      </PatternBlock>
    </PatternGroup>
  )
}
