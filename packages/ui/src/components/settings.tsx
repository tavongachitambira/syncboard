"use client"

import * as React from "react"
import { ChevronRightIcon, RotateCcwIcon, SearchIcon, XIcon } from "lucide-react"

import { cn } from "@workspace/ui/lib/utils"
import { highlightParts } from "@workspace/ui/lib/fuzzy"
import { Button } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"
import { Kbd, useIsApple } from "@workspace/ui/components/kbd"
import { toast } from "@workspace/ui/components/sonner"
import { Tip } from "@workspace/ui/components/tooltip"

/*
 * Settings.
 *  - Two save models, one per page, never mixed on a screen: toggles that apply the moment they
 *    change (use useOptimisticValue + SaveStatus per row), or a FORM of settings with one save
 *    bar (useSettingsForm + SettingsSaveBar). The save bar appears only when something is
 *    unsaved, says how many things, and keeps the draft when saving fails.
 *  - Every row says what it does in plain words. A setting that differs from its default shows
 *    "Changed" and a one-tap reset to the default, so people can experiment and get back.
 *  - Search filters rows (label, description and hidden keywords), hides sections with nothing
 *    left, opens Advanced so matches are never buried, and says so when there are none. "/"
 *    focuses it; Esc clears it.
 *  - Advanced settings are progressively disclosed, not hidden: an expander with a real
 *    aria-expanded button.
 *  - Layout: section nav at the side on wide screens, a scrolling tab row on narrow ones; the
 *    current section is tracked while scrolling; section anchors work as links.
 *  - Cmd/Ctrl+S saves; leaving with unsaved changes asks first.
 */

const SearchContext = React.createContext("")

/* ------------------------------------------------------------------ */
/* Form state                                                          */

const same = (a: unknown, b: unknown) =>
  Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b)

function useSettingsForm<T extends Record<string, unknown>>({
  initial,
  defaults,
  save,
}: {
  /** What is saved right now. */
  initial: T
  /** The factory values "Reset" returns to. */
  defaults: T
  /** Reject with an Error to keep the draft and show why. */
  save: (values: T) => Promise<unknown> | void
}) {
  const [saved, setSaved] = React.useState<T>(initial)
  const [values, setValues] = React.useState<T>(initial)
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const latestSave = React.useRef(save)
  React.useEffect(() => {
    latestSave.current = save
  })

  const keys = Object.keys(values) as (keyof T)[]
  const dirtyKeys = keys.filter((key) => !same(values[key], saved[key]))

  function set<K extends keyof T>(key: K, value: T[K]) {
    setValues((current) => ({ ...current, [key]: value }))
    setError(null)
  }

  async function commit() {
    if (dirtyKeys.length === 0 || saving) return
    const snapshot = values
    setSaving(true)
    setError(null)
    try {
      await latestSave.current(snapshot)
      setSaved(snapshot)
      toast.success("Settings saved")
    } catch (caught) {
      setError(caught instanceof Error && caught.message ? caught.message : "Something went wrong.")
    } finally {
      setSaving(false)
    }
  }

  return {
    values,
    set,
    /** Differs from the factory default: drives the "Changed" marker. */
    isChanged: (key: keyof T) => !same(values[key], defaults[key]),
    reset: <K extends keyof T>(key: K) => set(key, defaults[key]),
    resetAll: () => {
      setValues({ ...defaults })
      setError(null)
    },
    atDefaults: keys.every((key) => same(values[key], defaults[key])),
    discard: () => {
      setValues(saved)
      setError(null)
    },
    save: commit,
    dirty: dirtyKeys.length > 0,
    dirtyKeys,
    saving,
    error,
  }
}

type SaveBarForm = {
  dirty: boolean
  dirtyKeys: readonly PropertyKey[]
  saving: boolean
  error: string | null
  save: () => Promise<void>
  discard: () => void
}

function SettingsSaveBar({ form, className }: { form: SaveBarForm; className?: string }) {
  const apple = useIsApple()
  const latest = React.useRef(form)
  React.useEffect(() => {
    latest.current = form
  })

  React.useEffect(() => {
    if (!form.dirty) return
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault()
        void latest.current.save()
      }
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("keydown", shortcut)
    return () => {
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("keydown", shortcut)
    }
  }, [form.dirty])

  if (!form.dirty && !form.saving && !form.error) return null
  const count = form.dirtyKeys.length
  return (
    <div
      data-slot="settings-save-bar"
      className={cn(
        "sticky bottom-4 z-(--z-bar) flex flex-wrap items-center gap-3 rounded-card border border-border-strong bg-popover px-4 py-3 shadow-lift animate-pop",
        className
      )}
    >
      {form.error ? (
        <p role="alert" className="min-w-0 flex-1 text-sm">
          <span className="font-medium">Couldn&apos;t save.</span> {form.error} Your changes are
          still here.
        </p>
      ) : (
        <p role="status" className="min-w-0 flex-1 text-sm">
          {form.saving
            ? "Saving…"
            : `You have ${count} unsaved change${count === 1 ? "" : "s"}.`}
        </p>
      )}
      <div className="flex items-center gap-1">
        <Button variant="ghost" onClick={form.discard} aria-disabled={form.saving || undefined}>
          Discard
        </Button>
        <Button loading={form.saving} onClick={() => void form.save()}>
          Save changes
          <Kbd className="ms-1 border-primary-foreground/30 bg-transparent text-primary-foreground pointer-coarse:hidden">
            {apple ? "⌘S" : "Ctrl S"}
          </Kbd>
        </Button>
      </div>
    </div>
  )
}

function ResetAllButton({
  form,
  className,
}: {
  form: { atDefaults: boolean; resetAll: () => void }
  className?: string
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className={className}
      aria-disabled={form.atDefaults || undefined}
      onClick={() => {
        if (!form.atDefaults) form.resetAll()
      }}
    >
      <RotateCcwIcon data-icon="inline-start" />
      Reset all to defaults
    </Button>
  )
}

/* ------------------------------------------------------------------ */
/* Layout, search, sections, rows                                       */

type SettingsNavItem = { id: string; label: string; icon?: React.ReactNode }

function SettingsSearch({
  value,
  onChange,
  label = "Search settings",
}: {
  value: string
  onChange: (value: string) => void
  label?: string
}) {
  const inputRef = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return
      event.preventDefault()
      inputRef.current?.focus()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  return (
    <div role="search" className="relative">
      <SearchIcon
        aria-hidden="true"
        className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        ref={inputRef}
        type="search"
        value={value}
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        className="ps-8 pe-12 [&::-webkit-search-cancel-button]:hidden"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.preventDefault()
            onChange("")
          }
        }}
      />
      {value ? (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Clear search"
          className="absolute end-1.5 top-1/2 -translate-y-1/2"
          onClick={() => {
            onChange("")
            inputRef.current?.focus()
          }}
        >
          <XIcon />
        </Button>
      ) : (
        <Kbd className="pointer-events-none absolute end-2 top-1/2 -translate-y-1/2 pointer-coarse:hidden">
          /
        </Kbd>
      )}
    </div>
  )
}

function SettingsLayout({
  nav,
  title = "Settings",
  children,
  className,
}: {
  nav: readonly SettingsNavItem[]
  title?: string
  children: React.ReactNode
  className?: string
}) {
  const [query, setQuery] = React.useState("")
  const [active, setActive] = React.useState(nav[0]?.id ?? "")
  const rootRef = React.useRef<HTMLDivElement>(null)

  // Hide sections whose rows all fail the search, and flag "no results". Done on the DOM in a
  // layout effect so there is never a frame showing empty section shells.
  React.useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    let anyVisible = false
    root.querySelectorAll<HTMLElement>("[data-settings-section]").forEach((section) => {
      const hasRows = section.querySelector("[data-settings-row]:not([hidden])") !== null
      section.hidden = query !== "" && !hasRows
      if (hasRows) anyVisible = true
    })
    root.dataset.empty = query !== "" && !anyVisible ? "true" : "false"
  })

  // Track the section in view so the nav shows where you are.
  React.useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const sections = Array.from(root.querySelectorAll<HTMLElement>("[data-settings-section]"))
    if (sections.length === 0) return
    const observer = new IntersectionObserver(
      (entries) => {
        const top = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]
        if (top) setActive((top.target as HTMLElement).id)
      },
      { rootMargin: "-80px 0px -60% 0px" }
    )
    sections.forEach((section) => observer.observe(section))
    return () => observer.disconnect()
  }, [nav.length])

  return (
    <SearchContext.Provider value={query}>
      <div
        ref={rootRef}
        data-slot="settings-layout"
        data-searching={query ? "true" : undefined}
        data-empty="false"
        className={cn("group/settings grid gap-6 lg:grid-cols-[14rem_minmax(0,1fr)]", className)}
      >
        <aside className="lg:sticky lg:top-6 lg:self-start">
          <nav aria-label={title}>
            <ul className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-1 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0 lg:pb-0">
              {nav.map((item) => (
                <li key={item.id} className="shrink-0">
                  <a
                    href={`#${item.id}`}
                    aria-current={active === item.id ? "location" : undefined}
                    onClick={() => setActive(item.id)}
                    className="focus-ring flex h-8 items-center gap-2 rounded-control px-2.5 text-sm font-medium text-muted-foreground ready:hover:bg-muted ready:hover:text-foreground aria-[current=location]:bg-accent aria-[current=location]:text-foreground pointer-coarse:h-11"
                  >
                    {item.icon}
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </aside>
        <div className="flex min-w-0 flex-col gap-8">
          <SettingsSearch value={query} onChange={setQuery} />
          {children}
          <p
            role="status"
            className="hidden rounded-card border border-dashed border-border-strong px-4 py-8 text-center text-sm text-muted-foreground group-data-[empty=true]/settings:block"
          >
            {query ? `No settings match “${query}”. Try fewer or different words.` : ""}
          </p>
        </div>
      </div>
    </SearchContext.Provider>
  )
}

function SettingsSection({
  id,
  title,
  description,
  action,
  children,
  className,
}: {
  /** Anchor target for the nav (`#id`). */
  id: string
  title: string
  description?: React.ReactNode
  action?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  const headingId = React.useId()
  return (
    <section
      id={id}
      data-settings-section
      aria-labelledby={headingId}
      className={cn("scroll-mt-6", className)}
    >
      <header className="mb-2 flex items-start justify-between gap-3 px-1">
        <div className="min-w-0">
          <h2 id={headingId} className="text-base font-semibold">
            {title}
          </h2>
          {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {action}
      </header>
      <div className="divide-y divide-border overflow-hidden rounded-card border border-border bg-card">
        {children}
      </div>
    </section>
  )
}

function highlightLabel(label: string, tokens: readonly string[]) {
  const lower = label.toLowerCase()
  const indices: number[] = []
  for (const token of tokens) {
    const at = lower.indexOf(token)
    for (let i = 0; at >= 0 && i < token.length; i++) indices.push(at + i)
  }
  if (indices.length === 0) return label
  return highlightParts(label, indices).map((part, i) =>
    part.match ? (
      <mark key={i} className="rounded-sm bg-selection text-foreground">
        {part.text}
      </mark>
    ) : (
      <React.Fragment key={i}>{part.text}</React.Fragment>
    )
  )
}

function SettingsRow({
  label,
  description,
  keywords,
  htmlFor,
  changed = false,
  onReset,
  stacked = false,
  children,
  className,
}: {
  label: string
  description?: React.ReactNode
  /** Extra words the search should match ("dark", "theme" for Appearance). */
  keywords?: string
  /** id of the control, so the label is a real <label>. */
  htmlFor?: string
  /** Differs from the default: shows "Changed" and the reset button. */
  changed?: boolean
  onReset?: () => void
  /** Put the control under the text instead of beside it (wide controls). */
  stacked?: boolean
  children: React.ReactNode
  className?: string
}) {
  const query = React.useContext(SearchContext).trim().toLowerCase()
  const tokens = query.split(/\s+/).filter(Boolean)
  const haystack = [label, typeof description === "string" ? description : "", keywords ?? ""]
    .join(" ")
    .toLowerCase()
  const matches = tokens.every((token) => haystack.includes(token))
  const labelContent = highlightLabel(label, tokens)
  // Beside the control on a normal row; on the label line of a stacked row, so it never
  // sits in front of a wide control.
  const resetButton =
    changed && onReset ? (
      <Tip label="Reset to default">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Reset ${label} to default`}
          onClick={onReset}
        >
          <RotateCcwIcon />
        </Button>
      </Tip>
    ) : null

  return (
    <div
      data-settings-row
      hidden={!matches}
      data-changed={changed ? "true" : undefined}
      className={cn(
        "flex gap-3 px-4 py-3",
        stacked ? "flex-col" : "flex-col sm:flex-row sm:items-center sm:justify-between",
        className
      )}
    >
      <div className="min-w-0 flex-1 sm:max-w-md">
        <div className="flex flex-wrap items-center gap-x-2">
          {htmlFor ? (
            <label htmlFor={htmlFor} className="text-sm font-medium">
              {labelContent}
            </label>
          ) : (
            <p className="text-sm font-medium">{labelContent}</p>
          )}
          {changed ? (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />
              Changed<span className="sr-only"> from default</span>
            </span>
          ) : null}
          {stacked && resetButton ? <span className="ms-auto">{resetButton}</span> : null}
        </div>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      <div className={cn("flex items-center gap-1.5", stacked ? "w-full" : "shrink-0")}>
        {stacked ? null : resetButton}
        {children}
      </div>
    </div>
  )
}

function AdvancedSettings({
  label = "Advanced",
  description,
  defaultOpen = false,
  children,
}: {
  label?: string
  description?: string
  defaultOpen?: boolean
  children: React.ReactNode
}) {
  const query = React.useContext(SearchContext)
  const [open, setOpen] = React.useState(defaultOpen)
  const panelId = React.useId()
  const expanded = open || query.trim() !== ""
  return (
    <div data-slot="advanced-settings">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
        className="focus-ring-inset flex w-full items-center gap-2 px-4 py-3 text-start text-sm font-medium ready:hover:bg-muted pointer-coarse:min-h-11"
      >
        <ChevronRightIcon
          aria-hidden="true"
          className={cn(
            "size-4 transition-transform duration-(--duration-fast) rtl:rotate-180",
            expanded && "rotate-90 rtl:rotate-90"
          )}
        />
        {label}
        {description ? (
          <span className="text-xs font-normal text-muted-foreground">{description}</span>
        ) : null}
      </button>
      <div id={panelId} hidden={!expanded} className="divide-y divide-border border-t border-border">
        {children}
      </div>
    </div>
  )
}

export {
  useSettingsForm,
  SettingsLayout,
  SettingsSection,
  SettingsRow,
  SettingsSearch,
  AdvancedSettings,
  SettingsSaveBar,
  ResetAllButton,
}
export type { SettingsNavItem }
