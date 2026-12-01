"use client"

import { useSyncExternalStore } from "react"
import { useTheme } from "next-themes"
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react"

import { Tip } from "@components/tooltip"
import { Button } from "@components/button"

const noop = () => () => {}

const NEXT = { system: "light", light: "dark", dark: "system" } as const
const LABEL = { system: "System", light: "Light", dark: "Dark" } as const

/** Cycles system -> light -> dark. The icon shows the CURRENT choice; the label says so too. */
export function ThemeToggle() {
  const { theme, setTheme } = useTheme()
  const mounted = useSyncExternalStore(noop, () => true, () => false)
  const current = (mounted ? theme : "system") as keyof typeof NEXT
  const Icon = current === "dark" ? MoonIcon : current === "light" ? SunIcon : MonitorIcon
  const next = NEXT[current] ?? "light"

  return (
    <Tip label={`Theme: ${LABEL[current] ?? "System"}. Switch to ${LABEL[next]}`}>
      <Button
        variant="outline"
        size="icon"
        aria-label={`Theme: ${LABEL[current] ?? "System"}. Switch to ${LABEL[next]}`}
        onClick={() => setTheme(next)}
      >
        <Icon />
      </Button>
    </Tip>
  )
}
