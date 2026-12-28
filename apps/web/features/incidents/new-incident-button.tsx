import Link from "next/link"
import { PlusIcon } from "lucide-react"
import { Button } from "@components/button"

export function NewIncidentButton({ size }: { size?: "sm" }) {
  return (
    <Button asChild size={size}>
      <Link href="/dashboard/incidents/new">
        <PlusIcon data-icon="inline-start" />
        New incident
      </Link>
    </Button>
  )
}
