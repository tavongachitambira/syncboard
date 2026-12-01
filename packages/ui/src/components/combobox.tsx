"use client"

import * as React from "react"
import { CheckIcon, ChevronDownIcon, SearchIcon } from "lucide-react"

import { cn } from "@workspace/ui/lib/utils"
import { fuzzyMatch, highlightParts } from "@workspace/ui/lib/fuzzy"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@workspace/ui/components/popover"
import { Spinner } from "@workspace/ui/components/spinner"

/*
 * Dropdown / combobox for assignee, severity and service pickers.
 *  - The trigger is obviously a control: a visible caret that flips when open, a real hover
 *    border, 36px on desktop and 48px on touch.
 *  - It opens upward when there is no room below (Radix collision handling) and never
 *    clips: the list is capped to the available height and scrolls.
 *  - Lists longer than `searchThreshold` (default 10) get a search field with the same fuzzy
 *    matching as the command palette (name and keywords). Shorter lists use type-ahead
 *    instead (type "hi" to jump to "High").
 *  - Keyboard: Up / Down (wrapping, skipping disabled), Home / End, Enter or Space picks,
 *    Esc closes and returns focus to the trigger. `aria-activedescendant` keeps real focus
 *    on the field / list while the highlight moves.
 *  - Zero matches is a way out, not a wall: it says so and offers to clear the search.
 *  - `MultiCombobox` keeps the list open and shows a check per picked row.
 */

type ComboboxOption = {
  value: string
  label: string
  description?: string
  icon?: React.ReactNode
  keywords?: readonly string[]
  disabled?: boolean
}

type ComboboxCommon = {
  options: readonly ComboboxOption[]
  placeholder?: string
  searchPlaceholder?: string
  emptyLabel?: string
  searchThreshold?: number
  loading?: boolean
  size?: "default" | "sm"
  invalid?: boolean
  disabled?: boolean
  id?: string
  className?: string
  "aria-label"?: string
  "aria-labelledby"?: string
  "aria-describedby"?: string
}

type Filtered = { option: ComboboxOption; indices: number[] }

function filterOptions(options: readonly ComboboxOption[], query: string): Filtered[] {
  const q = query.trim()
  if (q === "") return options.map((option) => ({ option, indices: [] }))
  const out: Array<Filtered & { score: number }> = []
  for (const option of options) {
    const byLabel = fuzzyMatch(q, option.label)
    if (byLabel) {
      out.push({ option, indices: byLabel.indices, score: byLabel.score + 20 })
      continue
    }
    let best: number | null = null
    for (const word of [...(option.keywords ?? []), option.description ?? ""]) {
      if (!word) continue
      const hit = fuzzyMatch(q, word)
      if (hit && (best === null || hit.score > best)) best = hit.score
    }
    if (best !== null) out.push({ option, indices: [], score: best })
  }
  return out.sort((a, b) => b.score - a.score)
}

function ComboboxList({
  listId,
  options,
  selected,
  multiple,
  searchable,
  searchPlaceholder,
  emptyLabel,
  loading,
  label,
  onPick,
}: {
  listId: string
  options: readonly ComboboxOption[]
  selected: ReadonlySet<string>
  multiple: boolean
  searchable: boolean
  searchPlaceholder: string
  emptyLabel: string
  loading: boolean
  label: string | undefined
  onPick: (value: string) => void
}) {
  const [query, setQuery] = React.useState("")
  const [active, setActive] = React.useState(() =>
    Math.max(0, options.findIndex((option) => selected.has(option.value)))
  )
  const typeahead = React.useRef({ text: "", timer: 0 })
  const rows = filterOptions(options, query)
  const activeIndex = Math.min(active, Math.max(rows.length - 1, 0))
  const current = rows[activeIndex]
  const currentValue = current?.option.value
  const optionDomId = (value: string) => `${listId}-${value.replace(/[^\w-]/g, "_")}`

  React.useEffect(() => {
    if (currentValue === undefined) return
    document.getElementById(`${listId}-${currentValue.replace(/[^\w-]/g, "_")}`)?.scrollIntoView({
      block: "nearest",
    })
  }, [currentValue, listId])

  function step(from: number, direction: 1 | -1) {
    for (let i = 1; i <= rows.length; i++) {
      const index = (from + direction * i + rows.length * 2) % rows.length
      if (!rows[index]?.option.disabled) return index
    }
    return from
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || rows.length === 0) return
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault()
        setActive(step(activeIndex, 1))
        return
      case "ArrowUp":
        event.preventDefault()
        setActive(step(activeIndex, -1))
        return
      case "Home":
        if (searchable) return
        event.preventDefault()
        setActive(step(-1, 1))
        return
      case "End":
        if (searchable) return
        event.preventDefault()
        setActive(step(0, -1))
        return
      case "Enter":
        event.preventDefault()
        if (current && !current.option.disabled) onPick(current.option.value)
        return
      default:
        break
    }
    if (searchable) return
    if (event.key === " " && typeahead.current.text === "") {
      event.preventDefault()
      if (current && !current.option.disabled) onPick(current.option.value)
      return
    }
    if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      window.clearTimeout(typeahead.current.timer)
      typeahead.current.text += event.key.toLowerCase()
      typeahead.current.timer = window.setTimeout(() => {
        typeahead.current.text = ""
      }, 500)
      const index = rows.findIndex(
        (row) =>
          !row.option.disabled && row.option.label.toLowerCase().startsWith(typeahead.current.text)
      )
      if (index >= 0) setActive(index)
    }
  }

  const activeDescendant = currentValue === undefined ? undefined : optionDomId(currentValue)

  return (
    <div className="flex min-h-0 flex-col">
      {searchable ? (
        <div className="flex items-center gap-2 border-b border-border px-3 focus-within:shadow-[inset_0_-2px_0_0_var(--ring)]">
          <SearchIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <input
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={activeDescendant}
            aria-autocomplete="list"
            aria-label={searchPlaceholder}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={query}
            placeholder={searchPlaceholder}
            onChange={(event) => {
              setQuery(event.target.value)
              setActive(0)
            }}
            onKeyDown={onKeyDown}
            className="h-10 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground sm:text-sm"
          />
          {loading ? <Spinner label="Loading" className="text-muted-foreground" /> : null}
        </div>
      ) : null}
      <div
        id={listId}
        role="listbox"
        aria-label={label}
        aria-multiselectable={multiple || undefined}
        tabIndex={searchable ? -1 : 0}
        onKeyDown={searchable ? undefined : onKeyDown}
        aria-activedescendant={searchable ? undefined : activeDescendant}
        className="max-h-[min(20rem,calc(var(--radix-popover-content-available-height,20rem)-3rem))] overflow-y-auto overscroll-contain p-1 outline-none"
      >
        {loading && !searchable ? (
          <div className="flex items-center gap-2 px-2 py-2 text-sm text-muted-foreground">
            <Spinner />
            Loading
          </div>
        ) : null}
        {rows.map(({ option, indices }, index) => {
          const isSelected = selected.has(option.value)
          const isActive = index === activeIndex
          return (
            <div
              key={option.value}
              id={optionDomId(option.value)}
              role="option"
              aria-selected={isSelected}
              aria-disabled={option.disabled || undefined}
              data-active={isActive ? "true" : undefined}
              onPointerMove={() => {
                if (!isActive) setActive(index)
              }}
              onClick={() => {
                if (!option.disabled) onPick(option.value)
              }}
              className="flex min-h-8 cursor-default items-center gap-2 rounded-item px-2 py-1 text-sm data-[active=true]:bg-accent aria-disabled:text-subtle pointer-coarse:min-h-11 [&_svg:not([class*='size-'])]:size-4"
            >
              <CheckIcon
                aria-hidden="true"
                className={cn("shrink-0 text-primary", !isSelected && "invisible")}
              />
              {option.icon ? (
                <span aria-hidden="true" className="shrink-0 text-muted-foreground">
                  {option.icon}
                </span>
              ) : null}
              <span className="min-w-0 flex-1">
                <span className="block truncate">
                  {highlightParts(option.label, indices).map((part, partIndex) =>
                    part.match ? (
                      <mark key={partIndex} className="bg-transparent font-semibold text-foreground">
                        {part.text}
                      </mark>
                    ) : (
                      <span key={partIndex}>{part.text}</span>
                    )
                  )}
                </span>
                {option.description ? (
                  <span className="block truncate text-xs text-muted-foreground">
                    {option.description}
                  </span>
                ) : null}
              </span>
            </div>
          )
        })}
        {rows.length === 0 && !loading ? (
          <div className="px-3 py-5 text-center">
            <p className="text-sm">{emptyLabel}</p>
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="focus-ring mt-1 rounded-sm text-xs font-medium text-link underline-offset-2 hover:underline"
              >
                Clear search
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function ComboboxShell({
  common,
  selected,
  multiple,
  summary,
  onPick,
}: {
  common: ComboboxCommon
  selected: ReadonlySet<string>
  multiple: boolean
  summary: React.ReactNode
  onPick: (value: string, close: () => void) => void
}) {
  const [open, setOpen] = React.useState(false)
  const listId = React.useId()
  const {
    options,
    placeholder = "Select",
    searchPlaceholder = "Search",
    emptyLabel = "Nothing matches that.",
    searchThreshold = 10,
    loading = false,
    size = "default",
    invalid = false,
    disabled = false,
    id,
    className,
  } = common

  return (
    <Popover open={open} onOpenChange={(next) => setOpen(disabled ? false : next)}>
      <PopoverTrigger asChild>
        <button
          type="button"
          id={id}
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-invalid={invalid || undefined}
          aria-disabled={disabled || undefined}
          aria-label={common["aria-label"]}
          aria-labelledby={common["aria-labelledby"]}
          aria-describedby={common["aria-describedby"]}
          data-slot="combobox-trigger"
          className={cn(
            "group/combobox focus-ring flex w-full items-center gap-2 rounded-control border border-input bg-field px-3 text-start text-sm transition-colors",
            "ready:hover:border-foreground/40 aria-expanded:border-foreground/40 aria-invalid:border-destructive",
            "aria-disabled:cursor-not-allowed aria-disabled:border-border aria-disabled:bg-secondary aria-disabled:text-subtle",
            size === "sm" ? "h-8" : "h-9",
            "pointer-coarse:h-12 pointer-coarse:text-base",
            className
          )}
        >
          <span className="flex min-w-0 flex-1 items-center gap-2 truncate">
            {summary ?? <span className="truncate text-muted-foreground">{placeholder}</span>}
          </span>
          <ChevronDownIcon
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) group-aria-expanded/combobox:rotate-180"
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-(--radix-popover-trigger-width) min-w-56 p-0"
      >
        <ComboboxList
          listId={listId}
          options={options}
          selected={selected}
          multiple={multiple}
          searchable={options.length > searchThreshold}
          searchPlaceholder={searchPlaceholder}
          emptyLabel={emptyLabel}
          loading={loading}
          label={common["aria-label"]}
          onPick={(value) => onPick(value, () => setOpen(false))}
        />
      </PopoverContent>
    </Popover>
  )
}

function Combobox({
  value,
  onValueChange,
  ...common
}: ComboboxCommon & {
  value: string | null
  onValueChange: (value: string) => void
}) {
  const option = common.options.find((candidate) => candidate.value === value)
  const selected = React.useMemo(() => new Set(value ? [value] : []), [value])
  return (
    <ComboboxShell
      common={common}
      selected={selected}
      multiple={false}
      summary={
        option ? (
          <>
            {option.icon ? (
              <span aria-hidden="true" className="shrink-0 text-muted-foreground [&_svg:not([class*='size-'])]:size-4">
                {option.icon}
              </span>
            ) : null}
            <span className="truncate">{option.label}</span>
          </>
        ) : null
      }
      onPick={(next, close) => {
        onValueChange(next)
        close()
      }}
    />
  )
}

function MultiCombobox({
  values,
  onValuesChange,
  ...common
}: ComboboxCommon & {
  values: readonly string[]
  onValuesChange: (values: string[]) => void
}) {
  const selected = React.useMemo(() => new Set(values), [values])
  const labels = common.options
    .filter((option) => selected.has(option.value))
    .map((option) => option.label)
  const summary =
    labels.length === 0 ? null : (
      <span className="truncate">
        {labels.slice(0, 2).join(", ")}
        {labels.length > 2 ? (
          <span className="text-muted-foreground"> +{labels.length - 2}</span>
        ) : null}
      </span>
    )
  return (
    <ComboboxShell
      common={common}
      selected={selected}
      multiple
      summary={summary}
      onPick={(value) =>
        onValuesChange(
          selected.has(value) ? values.filter((existing) => existing !== value) : [...values, value]
        )
      }
    />
  )
}

export { Combobox, MultiCombobox }
export type { ComboboxOption }
