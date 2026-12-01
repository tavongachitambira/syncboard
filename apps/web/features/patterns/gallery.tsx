import Link from "next/link"

import { Logo } from "@/components/logo"
import { ThemeToggle } from "./theme-toggle"
import { Foundations } from "./sections/foundations"
import { Feedback } from "./sections/feedback"
import { Overlays } from "./sections/overlays"
import { DataDisplay } from "./sections/data"
import { Forms } from "./sections/forms"
import { Pickers } from "./sections/pickers"
import { Collaboration } from "./sections/collab"
import { Flows } from "./sections/flows"
import { Charts } from "./sections/charts"

const GROUPS = [
  { id: "foundations", label: "Foundations" },
  { id: "feedback", label: "Feedback" },
  { id: "overlays", label: "Overlays" },
  { id: "data", label: "Data" },
  { id: "forms", label: "Forms" },
  { id: "pickers", label: "Pickers" },
  { id: "collaboration", label: "Collaboration" },
  { id: "flows", label: "Flows" },
  { id: "charts", label: "Charts" },
] as const

/**
 * Dev gallery: one block per implemented pattern, using the real components in their real
 * states. Not a marketing page and not linked from the app.
 */
export function Gallery() {
  return (
    <div className="flex flex-1 flex-col">
      <header className="sticky top-0 z-(--z-bar) border-b border-border bg-background/90 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="mx-auto flex h-12 w-full max-w-5xl items-center gap-3 px-4 sm:px-6">
          <Logo href="/" />
          <span className="text-sm font-medium text-muted-foreground">Patterns</span>
          <div className="ms-auto">
            <ThemeToggle />
          </div>
        </div>
        <nav
          aria-label="Pattern groups"
          className="mx-auto w-full max-w-5xl overflow-x-auto px-4 pb-2 sm:px-6"
        >
          <ul className="flex w-max gap-1">
            {GROUPS.map((group) => (
              <li key={group.id}>
                <Link
                  href={`#${group.id}`}
                  className="focus-ring hit-area inline-flex h-8 items-center rounded-control px-2.5 text-sm text-muted-foreground transition-colors can-hover:hover:bg-muted can-hover:hover:text-foreground"
                >
                  {group.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </header>

      <main
        id="main"
        className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-between px-4 py-8 sm:px-6"
      >
        <div className="flex max-w-prose flex-col gap-1">
          <h1 className="text-xl font-semibold tracking-tight">Pattern gallery</h1>
          <p className="text-sm text-muted-foreground">
            Every pattern from the playbook, built from the real components. Use it to check
            keyboard, touch, light and dark, and reduced motion in one place.
          </p>
        </div>
        <Foundations />
        <Feedback />
        <Overlays />
        <DataDisplay />
        <Forms />
        <Pickers />
        <Collaboration />
        <Flows />
        <Charts />
      </main>
    </div>
  )
}
