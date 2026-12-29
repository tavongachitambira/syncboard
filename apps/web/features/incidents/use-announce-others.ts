"use client"

import { useEffect, useRef } from "react"
import type { ActivityResponse } from "@workspace/shared"

import { toast } from "@components/sonner"
import { describeActivity } from "./activity-timeline"

/**
 * Says who did what when the timeline gains entries from someone else, so the
 * page never changes under the reader without a word.
 */
export function useAnnounceOthers(
  incidentId: string,
  activities: readonly ActivityResponse[] | undefined,
  userId: string
) {
  const seen = useRef<{ incidentId: string; ids: ReadonlySet<string> }>(null)

  useEffect(() => {
    if (!activities) return
    const before = seen.current
    seen.current = {
      incidentId,
      ids: new Set(activities.map((activity) => activity.id)),
    }
    // What was there when the page opened is not news.
    if (before?.incidentId !== incidentId) return

    const news = activities.filter(
      (activity) => !before.ids.has(activity.id) && activity.actor.id !== userId
    )
    const [first] = news
    if (!first) return
    toast(
      news.length === 1
        ? `${first.actor.displayName} ${describeActivity(first)}`
        : `${news.length} new updates from your team`,
      // One announcement per entry, however often the effect runs.
      { id: first.id }
    )
  }, [incidentId, activities, userId])
}
