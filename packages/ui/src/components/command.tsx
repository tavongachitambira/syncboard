"use client"

import * as React from "react"
import { ChevronRightIcon, SearchIcon } from "lucide-react"

import { cn } from "@workspace/ui/lib/utils"
import { fuzzyMatch, highlightParts } from "@workspace/ui/lib/fuzzy"
import { Button } from "@workspace/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@workspace/ui/components/dialog"
import { Kbd, Shortcut } from "@workspace/ui/components/kbd"
import { Spinner } from "@workspace/ui/components/spinner"

/*
 * Command Palette (Cmd/Ctrl+K).
 *  - Fuzzy subsequence matching: "stg" finds Settings, Storage, Staging (lib/fuzzy), with the
 *    matched letters in bold. Label matches outrank keyword matches.
 *  - Never opens to a void: with an empty query it shows Recent (the last commands you ran),
 *    then Suggested, then everything grouped. Zero results is not a dead end either: it says
 *    so and offers rows to pick instead.
 *  - Keyboard first: Up / Down move (wrapping), Enter runs, Esc goes back exactly one level
 *    (nested menu -> clear the query -> close). The mouse never changes the highlight on
 *    scroll, only on real pointer movement.
 *  - Async never freezes the screen: a command whose `perform` returns a promise shows an
 *    inline spinner and the palette stays open until it settles (a failure is written under
 *    the list). `loadItems` adds server-side results (incidents, services) debounced 200ms
 *    with a spinner in the field, and `items: () => Promise<...>` lazy-loads a sub-menu.
 *  - Nested commands: Enter on a command with `items` opens it; a breadcrumb shows where you
 *    are and each crumb is clickable.
 *  - Disabled commands stay in the list; running one says why (`disabledReason`).
 *  - Accessibility: combobox + listbox with aria-activedescendant, groups with labels, a
 *    polite result count, 44px rows and a 16px field on touch. Dialog focus trap and return
 *    focus come from Radix.
 * Build `items` in a Client Component (they hold functions).
 */

type CommandItem = {
  id: string
  label: string
  /** Extra words that also match ("preferences" for Settings). */
  keywords?: readonly string[]
  group?: string
  icon?: React.ReactNode
  shortcut?: string[]
  /** Quiet right-aligned context ("Incident", "Service"). */
  hint?: string
  /** Listed under Suggested while the query is empty. */
  suggested?: boolean
  /** Run it. Return a promise to show an inline spinner until it settles. */
  perform?: () => void | Promise<unknown>
  /** A sub-menu. A function loads it lazily (inline spinner while it loads). */
  items?: readonly CommandItem[] | (() => Promise<readonly CommandItem[]>)
  disabled?: boolean
  disabledReason?: string
}

type Level = { id: string; label: string; items: readonly CommandItem[] | null }
type Row = { key: string; item: CommandItem; indices: number[] }
type Section = { id: string; label: string; rows: Row[] }

const MAX_PER_GROUP = 8
const MAX_TOTAL = 40
const RECENT_LIMIT = 5

function readRecent(key: string): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]")
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []
  } catch {
    return []
  }
}

function writeRecent(key: string, ids: string[]) {
  try {
    window.localStorage.setItem(key, JSON.stringify(ids))
  } catch {
    // Private mode or storage blocked: recents just won't persist.
  }
}

function toRow(sectionId: string, item: CommandItem, indices: number[] = []): Row {
  return { key: `${sectionId}:${item.id}`, item, indices }
}

function groupRows(rows: Row[], fallback: string): Section[] {
  const groups = new Map<string, Section>()
  for (const row of rows) {
    const label = row.item.group ?? fallback
    let section = groups.get(label)
    if (!section) {
      section = { id: `g-${label}`, label, rows: [] }
      groups.set(label, section)
    }
    if (section.rows.length < MAX_PER_GROUP) section.rows.push(row)
  }
  return [...groups.values()]
}

function buildSections({
  source,
  query,
  recent,
  nested,
  remote,
}: {
  source: readonly CommandItem[]
  query: string
  recent: readonly string[]
  nested: boolean
  remote: readonly CommandItem[]
}): { sections: Section[]; noMatch: boolean } {
  if (query === "") {
    const sections: Section[] = []
    const used = new Set<string>()
    if (!nested) {
      const recents = recent
        .flatMap((id) => {
          const item = source.find((candidate) => candidate.id === id)
          return item && !item.disabled ? [item] : []
        })
        .slice(0, RECENT_LIMIT)
      if (recents.length > 0) {
        sections.push({ id: "recent", label: "Recent", rows: recents.map((item) => toRow("recent", item)) })
        recents.forEach((item) => used.add(item.id))
      }
      const suggested = source
        .filter((item) => item.suggested && !used.has(item.id))
        .slice(0, RECENT_LIMIT)
      if (suggested.length > 0) {
        sections.push({
          id: "suggested",
          label: "Suggested",
          rows: suggested.map((item) => toRow("suggested", item)),
        })
        suggested.forEach((item) => used.add(item.id))
      }
    }
    const rest = source.filter((item) => !used.has(item.id)).map((item) => toRow("all", item))
    return { sections: [...sections, ...groupRows(rest, "Commands")], noMatch: false }
  }

  const ranked: Array<{ item: CommandItem; score: number; indices: number[] }> = []
  for (const item of source) {
    const byLabel = fuzzyMatch(query, item.label)
    if (byLabel) {
      ranked.push({ item, score: byLabel.score + 20, indices: byLabel.indices })
      continue
    }
    let best: number | null = null
    for (const word of item.keywords ?? []) {
      const hit = fuzzyMatch(query, word)
      if (hit && (best === null || hit.score > best)) best = hit.score
    }
    if (best !== null) ranked.push({ item, score: best, indices: [] })
  }
  ranked.sort((a, b) => b.score - a.score)

  const local = groupRows(
    ranked.slice(0, MAX_TOTAL).map((entry) => toRow("hit", entry.item, entry.indices)),
    "Commands"
  )
  const seen = new Set(ranked.map((entry) => entry.item.id))
  const fromServer = groupRows(
    remote.filter((item) => !seen.has(item.id)).map((item) => toRow("remote", item)),
    "Results"
  )
  const sections = [...local, ...fromServer]
  if (sections.length > 0) return { sections, noMatch: false }

  const fallback = (
    source.some((item) => item.suggested) ? source.filter((item) => item.suggested) : source
  ).slice(0, RECENT_LIMIT)
  return {
    sections: [{ id: "try", label: "Try one of these", rows: fallback.map((item) => toRow("try", item)) }],
    noMatch: true,
  }
}

function optionId(listId: string, key: string) {
  return `${listId}-${key.replace(/[^\w-]/g, "_")}`
}

/* ------------------------------------------------------------------ */

type EscapeHandler = (event: KeyboardEvent) => void

function PaletteBody({
  items,
  loadItems,
  placeholder,
  recentKey,
  onOpenChange,
  escapeRef,
}: {
  items: readonly CommandItem[]
  loadItems?: (query: string, signal: AbortSignal) => Promise<readonly CommandItem[]>
  placeholder: string
  recentKey: string
  onOpenChange: (open: boolean) => void
  escapeRef: React.RefObject<EscapeHandler | null>
}) {
  const listId = React.useId()
  const [query, setQuery] = React.useState("")
  const [stack, setStack] = React.useState<Level[]>([])
  const [active, setActive] = React.useState(0)
  const [busyId, setBusyId] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [recent, setRecent] = React.useState<string[]>(() => readRecent(recentKey))
  const [remote, setRemote] = React.useState<{ query: string; items: readonly CommandItem[] } | null>(null)
  const [remoteLoading, setRemoteLoading] = React.useState(false)
  const loadRef = React.useRef(loadItems)

  React.useEffect(() => {
    loadRef.current = loadItems
  })

  const level = stack[stack.length - 1]
  const nested = stack.length > 0
  const source: readonly CommandItem[] = level ? (level.items ?? []) : items
  const trimmed = query.trim()
  const remoteItems = !nested && remote && remote.query === trimmed ? remote.items : []
  const { sections, noMatch } = buildSections({
    source,
    query: trimmed,
    recent,
    nested,
    remote: remoteItems,
  })
  const flat = sections.flatMap((section) => section.rows)
  const activeIndex = Math.min(active, Math.max(flat.length - 1, 0))
  const current = flat[activeIndex]
  const currentKey = current?.key
  const levelLoading = level !== undefined && level.items === null

  // Server results, debounced; the field shows a spinner while they load.
  React.useEffect(() => {
    if (nested || trimmed.length < 2 || !loadRef.current) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      const load = loadRef.current
      if (!load) return
      setRemoteLoading(true)
      load(trimmed, controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) setRemote({ query: trimmed, items: result })
        })
        .catch(() => undefined)
        .finally(() => {
          if (!controller.signal.aborted) setRemoteLoading(false)
        })
    }, 200)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
      setRemoteLoading(false)
    }
  }, [nested, trimmed])

  React.useEffect(() => {
    if (!currentKey) return
    document.getElementById(optionId(listId, currentKey))?.scrollIntoView({ block: "nearest" })
  }, [currentKey, listId])

  // Esc goes back exactly one level: nested menu, then the query, then closes (Radix).
  React.useEffect(() => {
    escapeRef.current = (event) => {
      if (nested) {
        event.preventDefault()
        setStack((levels) => levels.slice(0, -1))
        setQuery("")
        setActive(0)
        setError(null)
      } else if (query !== "") {
        event.preventDefault()
        setQuery("")
        setActive(0)
      }
    }
    return () => {
      escapeRef.current = null
    }
  })

  function remember(id: string) {
    const next = [id, ...recent.filter((existing) => existing !== id)].slice(0, RECENT_LIMIT)
    setRecent(next)
    writeRecent(recentKey, next)
  }

  function openChild(item: CommandItem) {
    const children = item.items
    if (!children) return
    setQuery("")
    setActive(0)
    setError(null)
    if (typeof children !== "function") {
      setStack((levels) => [...levels, { id: item.id, label: item.label, items: children }])
      return
    }
    setStack((levels) => [...levels, { id: item.id, label: item.label, items: null }])
    children()
      .then((loaded) =>
        setStack((levels) =>
          levels.map((entry) =>
            entry.id === item.id && entry.items === null ? { ...entry, items: loaded } : entry
          )
        )
      )
      .catch(() => {
        setStack((levels) => levels.filter((entry) => !(entry.id === item.id && entry.items === null)))
        setError(`Couldn't load ${item.label}. Try again.`)
      })
  }

  function fail(item: CommandItem, caught: unknown) {
    const reason = caught instanceof Error && caught.message ? ` ${caught.message}` : ""
    setError(`Couldn't run ${item.label}.${reason}`)
  }

  async function run(item: CommandItem) {
    if (item.disabled) {
      setError(item.disabledReason ?? `${item.label} isn't available right now.`)
      return
    }
    if (item.items) {
      openChild(item)
      return
    }
    if (!item.perform) return
    setError(null)
    remember(item.id)
    let result: void | Promise<unknown>
    try {
      result = item.perform()
    } catch (caught) {
      fail(item, caught)
      return
    }
    if (result instanceof Promise) {
      setBusyId(item.id)
      try {
        await result
        onOpenChange(false)
      } catch (caught) {
        fail(item, caught)
      } finally {
        setBusyId(null)
      }
    } else {
      onOpenChange(false)
    }
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      if (flat.length === 0) return
      const step = event.key === "ArrowDown" ? 1 : -1
      setActive((activeIndex + step + flat.length) % flat.length)
    } else if (event.key === "Enter") {
      event.preventDefault()
      if (current) void run(current.item)
    }
  }

  const resultCount = noMatch ? 0 : flat.length

  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 focus-within:shadow-[inset_0_-2px_0_0_var(--ring)]">
        <SearchIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <input
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={currentKey ? optionId(listId, currentKey) : undefined}
          aria-label="Search commands"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          value={query}
          placeholder={level ? `Search ${level.label.toLowerCase()}` : placeholder}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(0)
            setError(null)
          }}
          onKeyDown={onKeyDown}
          className="h-12 min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground sm:text-sm"
        />
        {remoteLoading ? <Spinner label="Searching" className="text-muted-foreground" /> : null}
      </div>

      {nested ? (
        <nav
          aria-label="Command path"
          className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-1.5 text-xs text-muted-foreground"
        >
          <button
            type="button"
            onClick={() => {
              setStack([])
              setQuery("")
              setActive(0)
            }}
            className="focus-ring rounded-sm hover:text-foreground"
          >
            Commands
          </button>
          {stack.map((entry, index) => (
            <React.Fragment key={entry.id}>
              <ChevronRightIcon aria-hidden="true" className="size-3 rtl:rotate-180" />
              {index < stack.length - 1 ? (
                <button
                  type="button"
                  onClick={() => {
                    setStack(stack.slice(0, index + 1))
                    setQuery("")
                    setActive(0)
                  }}
                  className="focus-ring rounded-sm hover:text-foreground"
                >
                  {entry.label}
                </button>
              ) : (
                <span aria-current="page" className="font-medium text-foreground">
                  {entry.label}
                </span>
              )}
            </React.Fragment>
          ))}
        </nav>
      ) : null}

      <div
        id={listId}
        role="listbox"
        aria-label="Results"
        className="max-h-[min(24rem,60dvh)] overflow-y-auto overscroll-contain p-1.5"
      >
        {levelLoading ? (
          <div className="flex items-center gap-2 px-3 py-6 text-sm text-muted-foreground">
            <Spinner />
            Loading {level?.label.toLowerCase()}
          </div>
        ) : null}
        {noMatch ? (
          <div className="px-3 pt-4 pb-2 text-center">
            <p className="text-sm">No commands match &ldquo;{trimmed}&rdquo;.</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Try a shorter word, or start from one of these.
            </p>
          </div>
        ) : null}
        {sections.map((section) => (
          <div key={section.id} role="group" aria-labelledby={`${listId}-${section.id}`}>
            <div
              id={`${listId}-${section.id}`}
              role="presentation"
              className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground"
            >
              {section.label}
            </div>
            {section.rows.map((row) => {
              const index = flat.indexOf(row)
              const isActive = index === activeIndex
              const busy = busyId === row.item.id
              return (
                <div
                  key={row.key}
                  id={optionId(listId, row.key)}
                  role="option"
                  aria-selected={isActive}
                  aria-disabled={row.item.disabled || undefined}
                  aria-busy={busy || undefined}
                  data-active={isActive ? "true" : undefined}
                  onPointerMove={() => {
                    if (!isActive) setActive(index)
                  }}
                  onClick={() => void run(row.item)}
                  className="flex min-h-9 cursor-default items-center gap-2.5 rounded-item px-2 text-sm data-[active=true]:bg-accent aria-disabled:text-subtle pointer-coarse:min-h-11 [&_svg:not([class*='size-'])]:size-4"
                >
                  {row.item.icon ? (
                    <span aria-hidden="true" className="shrink-0 text-muted-foreground">
                      {row.item.icon}
                    </span>
                  ) : null}
                  <span className="min-w-0 flex-1 truncate">
                    {highlightParts(row.item.label, row.indices).map((part, partIndex) =>
                      part.match ? (
                        <mark key={partIndex} className="bg-transparent font-semibold text-foreground">
                          {part.text}
                        </mark>
                      ) : (
                        <span key={partIndex}>{part.text}</span>
                      )
                    )}
                  </span>
                  {row.item.hint ? (
                    <span className="shrink-0 text-xs text-muted-foreground max-sm:hidden">
                      {row.item.hint}
                    </span>
                  ) : null}
                  {busy ? (
                    <Spinner label="Working" className="text-muted-foreground" />
                  ) : row.item.items ? (
                    <ChevronRightIcon aria-hidden="true" className="shrink-0 text-muted-foreground rtl:rotate-180" />
                  ) : row.item.shortcut ? (
                    <Shortcut keys={row.item.shortcut} className="shrink-0 max-sm:hidden" />
                  ) : null}
                </div>
              )
            })}
          </div>
        ))}
      </div>

      {error ? (
        <p role="alert" className="border-t border-border px-3 py-2 text-xs text-foreground">
          {error}
        </p>
      ) : null}

      <div className="flex items-center gap-4 border-t border-border px-3 py-2 text-xs text-muted-foreground pointer-coarse:hidden">
        <span className="inline-flex items-center gap-1.5">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd>
          Move
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Kbd>↵</Kbd>
          Run
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Kbd>Esc</Kbd>
          {nested ? "Back" : query ? "Clear" : "Close"}
        </span>
      </div>

      <p role="status" className="sr-only">
        {levelLoading || remoteLoading
          ? "Loading"
          : `${resultCount} ${resultCount === 1 ? "result" : "results"}`}
      </p>
    </div>
  )
}

/* ------------------------------------------------------------------ */

type CommandPaletteProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  items: readonly CommandItem[]
  /** Server-side results for a query (debounced, aborted when the query changes). Pass a stable function. */
  loadItems?: (query: string, signal: AbortSignal) => Promise<readonly CommandItem[]>
  placeholder?: string
  /** localStorage key for the "Recent" list. */
  recentKey?: string
}

function CommandPalette({
  open,
  onOpenChange,
  items,
  loadItems,
  placeholder = "Search incidents and services, or run a command",
  recentKey = "syncboard:recent-commands",
}: CommandPaletteProps) {
  const escapeRef = React.useRef<EscapeHandler | null>(null)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showClose={false}
        onEscapeKeyDown={(event) => escapeRef.current?.(event)}
        className="top-[8dvh] bottom-auto mt-0 w-[calc(100%-1rem)] max-w-xl gap-0 overflow-hidden p-0 sm:top-[12dvh]"
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <DialogDescription className="sr-only">
          Search commands, pages and incidents. Use the arrow keys to move, Enter to run, and
          Escape to go back.
        </DialogDescription>
        <PaletteBody
          items={items}
          loadItems={loadItems}
          placeholder={placeholder}
          recentKey={recentKey}
          onOpenChange={onOpenChange}
          escapeRef={escapeRef}
        />
      </DialogContent>
    </Dialog>
  )
}

type PaletteContextValue = { open: boolean; setOpen: (open: boolean) => void; toggle: () => void }
const PaletteContext = React.createContext<PaletteContextValue | null>(null)

/** Mounts the palette once and binds Cmd/Ctrl+K from anywhere. */
function CommandPaletteProvider({
  children,
  ...palette
}: Omit<CommandPaletteProps, "open" | "onOpenChange"> & { children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false)

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault()
        setOpen((value) => !value)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  const value = React.useMemo(
    () => ({ open, setOpen, toggle: () => setOpen((current) => !current) }),
    [open]
  )

  return (
    <PaletteContext.Provider value={value}>
      {children}
      <CommandPalette open={open} onOpenChange={setOpen} {...palette} />
    </PaletteContext.Provider>
  )
}

function useCommandPalette() {
  const value = React.useContext(PaletteContext)
  if (!value) throw new Error("useCommandPalette must be used inside <CommandPaletteProvider>")
  return value
}

/** Header button: a search affordance that shows the shortcut (icon only on phones). */
function CommandPaletteTrigger({ className }: { className?: string }) {
  const { toggle } = useCommandPalette()
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={toggle}
      aria-label="Search and commands"
      className={cn("text-muted-foreground", className)}
    >
      <SearchIcon data-icon="inline-start" />
      <span className="max-sm:hidden">Search</span>
      <Shortcut keys={["mod", "K"]} className="ms-2 max-sm:hidden" />
    </Button>
  )
}

export {
  CommandPalette,
  CommandPaletteProvider,
  CommandPaletteTrigger,
  useCommandPalette,
}
export type { CommandItem, CommandPaletteProps }
