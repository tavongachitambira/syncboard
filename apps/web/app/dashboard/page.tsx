"use client"

import { ActivityIcon } from "lucide-react"

import { EmptyState } from "@components/empty-state"
import { useSession } from "@/features/dashboard/session"

// The shell (nav, header, command palette, session loading) lives in app/dashboard/layout.tsx.
// This page proves the session works end to end; the incident list replaces the empty state
// in a later phase.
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
      <EmptyState
        icon={<ActivityIcon />}
        title="No incidents yet"
        description="When your team opens an incident it will show up here, with its severity, status and owner. Nothing needs your attention right now."
      />
    </div>
  )
}
