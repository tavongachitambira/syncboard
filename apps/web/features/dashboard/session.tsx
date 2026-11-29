"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import { getMe, type Session } from "@/features/auth/api"

type SessionState =
  | { status: "loading" }
  | { status: "ready"; session: Session }
  | { status: "failed" }

type SessionContextValue = { state: SessionState; retry: () => void }

const SessionContext = createContext<SessionContextValue | null>(null)

// Loads the signed-in user once for the whole dashboard and shares it, so the header, the menu
// and every page read the same value instead of each fetching it.
export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: "loading" })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    getMe()
      .then((session) => {
        if (active) setState({ status: "ready", session })
      })
      .catch(() => {
        if (active) setState({ status: "failed" })
      })
    return () => {
      active = false
    }
  }, [attempt])

  const retry = useCallback(() => {
    setState({ status: "loading" })
    setAttempt((count) => count + 1)
  }, [])

  const value = useMemo(() => ({ state, retry }), [state, retry])
  return <SessionContext value={value}>{children}</SessionContext>
}

export function useSessionState(): SessionContextValue {
  const value = useContext(SessionContext)
  if (!value) throw new Error("useSessionState must be used inside <SessionProvider>")
  return value
}

/** For pages: the shell only renders them once the session is ready. */
export function useSession(): Session {
  const { state } = useSessionState()
  if (state.status !== "ready") {
    throw new Error("useSession was called before the session finished loading")
  }
  return state.session
}
