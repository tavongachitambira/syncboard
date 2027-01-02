import { SyncPulse } from "@components/presence"
import type { LiveState } from "@/lib/realtime"

// The indicator's own words say "Live" and "Reconnecting".
const LABEL: Partial<Record<LiveState, string>> = {
  syncing: "Connecting",
  offline: "Live updates off",
}

/** Whether what is on screen is being kept up to date. */
export function LiveBadge({ state }: { state: LiveState }) {
  return <SyncPulse state={state} label={LABEL[state]} />
}
