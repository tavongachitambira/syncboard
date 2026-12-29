import type { Metadata } from "next"
import type { ReactNode } from "react"
import { DashboardShell } from "@/features/dashboard/shell"

// A plain string here would drop the root layout's "| SyncBoard" suffix from
// every page below, so the template is repeated.
export const metadata: Metadata = {
  title: { default: "Dashboard", template: "%s | SyncBoard" },
}

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return <DashboardShell>{children}</DashboardShell>
}
