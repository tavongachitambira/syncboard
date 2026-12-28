"use client"

import { useEffect, useRef } from "react"

/**
 * Scrolls an element into view each time `change` becomes something new, without
 * moving focus. For messages that can sit a screen away from the control that
 * caused them, as they do on a phone.
 */
export function useReveal<T extends HTMLElement>(change: unknown) {
  const ref = useRef<T>(null)

  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" })
  }, [change])

  return ref
}
