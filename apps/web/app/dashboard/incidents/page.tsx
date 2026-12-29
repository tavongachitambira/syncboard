import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"
import {
  IncidentList,
  IncidentListFallback,
} from "@/features/incidents/incident-list"

export const metadata: Metadata = { title: "Incidents" }

export default async function IncidentsPage() {
  // Render per request. The list keeps its filters in the query string, and if
  // this page is prerendered, Next's client router stores the first URL it saw
  // under the bare path: links back to the unfiltered list then do nothing.
  await connection()

  return (
    <Suspense fallback={<IncidentListFallback />}>
      <IncidentList />
    </Suspense>
  )
}
