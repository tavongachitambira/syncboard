import type { Metadata } from "next"
import { NewIncident } from "@/features/incidents/new-incident"

export const metadata: Metadata = { title: "New incident" }

export default function NewIncidentPage() {
  return <NewIncident />
}
