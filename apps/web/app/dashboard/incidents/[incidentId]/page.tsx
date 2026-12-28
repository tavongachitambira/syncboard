import type { Metadata } from "next"
import { IncidentDetail } from "@/features/incidents/incident-detail"

export const metadata: Metadata = { title: "Incident" }

export default async function IncidentPage({
  params,
}: {
  params: Promise<{ incidentId: string }>
}) {
  const { incidentId } = await params
  // Keyed, so nothing from one incident carries over to another.
  return <IncidentDetail key={incidentId} incidentId={incidentId} />
}
