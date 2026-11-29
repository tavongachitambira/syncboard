import { Skeleton } from "@components/skeleton"

// Shaped like the page that is coming (title, subtitle, a card) so nothing jumps when it
// arrives. The shell around it is already on screen.
export default function DashboardLoading() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading
      </span>
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-4 w-72 max-w-full" />
      <Skeleton className="h-40 w-full" />
    </div>
  )
}
