"use client"

import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react"

type Settled<T> = {
  // Which request this result answers.
  key: string
  attempt: number
  data?: T
  error?: unknown
}

/**
 * Reads one thing from the API and keeps track of it.
 *
 * `key` names the request: when it changes, `load` is called again. Only the
 * newest request may write its answer, so a slow old response can never replace
 * a newer one.
 */
export function useResource<T>(key: string, load: () => Promise<T>) {
  const [attempt, setAttempt] = useState(0)
  const [settled, setSettled] = useState<Settled<T> | null>(null)
  const newest = useRef(0)
  const request = useRef({ key, attempt })
  const fetchNow = useEffectEvent(load)

  useEffect(() => {
    newest.current += 1
    const ticket = newest.current
    request.current = { key, attempt }

    fetchNow().then(
      (data) => {
        if (newest.current === ticket) setSettled({ key, attempt, data })
      },
      (error: unknown) => {
        if (newest.current !== ticket) return
        setSettled((previous) => ({
          key,
          attempt,
          // A failed reload keeps what is already on screen.
          data: previous?.key === key ? previous.data : undefined,
          error,
        }))
      }
    )

    return () => {
      newest.current += 1
    }
  }, [key, attempt])

  const reload = useCallback(() => setAttempt((n) => n + 1), [])

  // For an answer that arrived another way (a write returns the new record).
  // Anything still in flight is older than it, so it is ignored.
  const setData = useCallback((data: T) => {
    newest.current += 1
    setSettled({ ...request.current, data })
  }, [])

  // For a write that answers with only one item of what was read (a list, say):
  // applies it to what is on screen, then reads the whole thing again, as a
  // read already in flight may hold something this one doesn't.
  const update = useCallback((change: (data: T) => T) => {
    newest.current += 1
    setSettled((previous) =>
      previous?.data === undefined
        ? previous
        : { ...previous, data: change(previous.data) }
    )
    setAttempt((n) => n + 1)
  }, [])

  const current = settled?.key === key ? settled : undefined
  const pending = current?.attempt !== attempt

  return {
    data: current?.data,
    // The previous answer while a different request (new filters) is loading.
    staleData: current ? undefined : settled?.data,
    error: pending ? undefined : current?.error,
    pending,
    reload,
    setData,
    update,
  }
}
