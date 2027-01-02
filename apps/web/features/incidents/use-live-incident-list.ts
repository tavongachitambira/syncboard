"use client"

import { useEffect, useEffectEvent, useState } from "react"

import { toast } from "@components/sonner"
import {
  followOrganization,
  type LiveState,
  type OrganizationNews,
} from "@/lib/realtime"
import { expectChanges } from "./api"

/**
 * Keeps a list of incidents up to date while it is on screen, and says how that
 * is going. New incidents are also announced, so a row never appears without a
 * word; other changes update quietly.
 */
export function useLiveIncidentList(reload: () => void): LiveState {
  const [state, setState] = useState<LiveState>("syncing")
  const update = useEffectEvent(
    ({ declared, changed, reconnected }: OrganizationNews) => {
      // Something is known, or likely, to be newer than a cached or replica
      // copy. Right after the page loads neither is the case.
      if (declared.length > 0 || changed || reconnected) expectChanges()
      reload()

      const [first] = declared
      if (!first) return
      toast(
        declared.length === 1
          ? `New incident: ${first.title}`
          : `${declared.length} new incidents`,
        { id: first.id }
      )
    }
  )

  useEffect(() => followOrganization((news) => update(news), setState), [])

  return state
}
