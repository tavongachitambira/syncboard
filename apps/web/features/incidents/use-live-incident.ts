"use client"

import { useEffect, useEffectEvent, useState } from "react"
import { followIncident, type LiveState } from "@/lib/realtime"

/** Follows an incident while the page is open and says how that is going. */
export function useLiveIncident(
  incidentId: string,
  onChange: () => void
): LiveState {
  const [live, setLive] = useState<{ incidentId: string; state: LiveState }>({
    incidentId,
    state: "syncing",
  })
  const changed = useEffectEvent(onChange)

  useEffect(
    () =>
      followIncident(incidentId, {
        onChange: () => changed(),
        onState: (state) => setLive({ incidentId, state }),
      }),
    [incidentId]
  )

  return live.incidentId === incidentId ? live.state : "syncing"
}
