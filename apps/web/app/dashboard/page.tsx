"use client"

import { useSession } from "@/features/dashboard/session"
import { ActiveIncidents } from "@/features/incidents/active-incidents"

// The shell (nav, header, command palette, session loading) lives in app/dashboard/layout.tsx.
// The overview shows what needs attention now; /dashboard/incidents has everything.
export default function OverviewPage() {
  const { user, organization } = useSession()

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight">Overview</h1>
        <p className="text-sm text-muted-foreground">
          Signed in as <span className="font-medium text-foreground">{user.displayName}</span>,{" "}
          <span className="capitalize">{user.role.toLowerCase()}</span> in{" "}
          <span className="font-medium text-foreground">{organization.name}</span>.
        </p>
      </header>
      <ActiveIncidents />
    </div>
  )
}
