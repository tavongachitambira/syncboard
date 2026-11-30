import type { ComponentProps, ReactNode } from "react"

import { cn } from "@workspace/ui/lib/utils"

/** One labelled block per pattern in the dev gallery. `id` is the pattern slug and the URL anchor. */
export function PatternBlock({
  id,
  title,
  note,
  children,
}: {
  id: string
  title: string
  note?: ReactNode
  children: ReactNode
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="flex scroll-mt-28 flex-col gap-3"
    >
      <header className="flex flex-col gap-1">
        <h3 id={`${id}-title`} className="text-lg font-semibold">
          {title}
        </h3>
        {note ? (
          <p className="max-w-prose text-sm text-muted-foreground">{note}</p>
        ) : null}
      </header>
      <div className="flex flex-col gap-within rounded-card border border-border bg-card p-4">
        {children}
      </div>
    </section>
  )
}

/** Related demos on one line; wraps on narrow screens. 12px apart (Proximity). */
export function DemoRow({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("flex flex-wrap items-center gap-within", className)}
      {...props}
    />
  )
}

/** A group of related pattern blocks. `id` is the anchor the gallery nav links to. */
export function PatternGroup({
  id,
  title,
  description,
  children,
}: {
  id: string
  title: string
  description?: ReactNode
  children: ReactNode
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-heading`}
      className="flex scroll-mt-28 flex-col gap-6"
    >
      <header className="flex flex-col gap-1 border-b border-border pb-3">
        <h2 id={`${id}-heading`} className="text-lg font-semibold tracking-tight">
          {title}
        </h2>
        {description ? (
          <p className="max-w-prose text-sm text-muted-foreground">{description}</p>
        ) : null}
      </header>
      {children}
    </section>
  )
}

/** Small caption above a demo state ("Loading", "Error", "Disabled"). */
export function DemoLabel({ className, ...props }: ComponentProps<"p">) {
  return (
    <p
      className={cn("text-xs font-medium text-muted-foreground", className)}
      {...props}
    />
  )
}
