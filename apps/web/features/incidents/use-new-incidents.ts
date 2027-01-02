"use client"

import { useEffect, useEffectEvent } from "react"

import { toast } from "@components/sonner"
import { followOrganization, type OrganizationNews } from "@/lib/realtime"
import { expectChanges } from "./api"

/**
 * Keeps a view of many incidents up to date with newly declared ones, and says
 * so when one arrives, so rows never appear without a word.
 */
export function useNewIncidents(reload: () => void): void {
  const changed = useEffectEvent(
    ({ declared, reconnected }: OrganizationNews) => {
      // Something is known, or likely, to be newer than a cached or replica
      // copy. Right after the page loads neither is the case.
      if (declared.length > 0 || reconnected) expectChanges()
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

  useEffect(() => followOrganization((news) => changed(news)), [])
}
