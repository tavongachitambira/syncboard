"use client"

import { useState } from "react"
import { CircleCheckIcon } from "lucide-react"
import {
  IncidentStatus,
  Severity,
  updateIncidentSchema,
  type IncidentResponse,
  type UpdateIncidentInput,
} from "@workspace/shared"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@components/alert-dialog"
import { Button } from "@components/button"
import { SaveStatus } from "@components/save-status"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@components/select"
import {
  SeverityBadge,
  SEVERITY_LABEL,
  StatusBadge,
  STATUS_LABEL,
} from "@components/status"
import { resolveIncident, updateIncident } from "./api"

// Resolved is reached through its own endpoint, so it is not offered here.
const ACTIVE_STATUSES = Object.values(IncidentStatus).filter(
  (status) => status !== "RESOLVED"
)

type Pending = Pick<UpdateIncidentInput, "status" | "severity"> & {
  resolve?: boolean
}

export function IncidentActions({
  incident,
  onSaved,
  onFailed,
}: {
  incident: IncidentResponse
  onSaved: (updated: IncidentResponse) => void
  onFailed: (error: unknown) => void
}) {
  // The change on its way to the server. The controls show it, and ignore
  // further changes until it lands: nothing is shown as saved before it is.
  const [pending, setPending] = useState<Pending | null>(null)
  const [savedAt, setSavedAt] = useState<Date | null>(null)

  async function send(
    change: Pending,
    request: () => Promise<IncidentResponse>
  ) {
    if (pending) return
    setPending(change)
    setSavedAt(null)
    try {
      onSaved(await request())
      setSavedAt(new Date())
    } catch (error) {
      onFailed(error)
    } finally {
      setPending(null)
    }
  }

  function update(change: Pick<UpdateIncidentInput, "status" | "severity">) {
    // The version on screen goes with the change: if someone else has changed
    // the incident since, the API refuses rather than overwriting their work.
    const input = updateIncidentSchema.safeParse({
      ...change,
      version: incident.version,
    })
    if (!input.success) return
    void send(change, () => updateIncident(incident.id, input.data))
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <span id="incident-status" className="text-xs text-muted-foreground">
            Status
          </span>
          <Select
            value={pending?.status ?? incident.status}
            onValueChange={(value) => {
              const status = ACTIVE_STATUSES.find((item) => item === value)
              if (status) update({ status })
            }}
          >
            <SelectTrigger aria-labelledby="incident-status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ACTIVE_STATUSES.map((status) => (
                <SelectItem key={status} value={status}>
                  <StatusBadge
                    status={status}
                    aria-label={STATUS_LABEL[status]}
                  />
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <span
            id="incident-severity"
            className="text-xs text-muted-foreground"
          >
            Severity
          </span>
          <Select
            value={pending?.severity ?? incident.severity}
            onValueChange={(value) => {
              const severity = Object.values(Severity).find(
                (item) => item === value
              )
              if (severity) update({ severity })
            }}
          >
            <SelectTrigger aria-labelledby="incident-severity">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.values(Severity).map((severity) => (
                <SelectItem key={severity} value={severity}>
                  <SeverityBadge
                    severity={severity}
                    aria-label={SEVERITY_LABEL[severity]}
                  />
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              variant="outline"
              loading={pending?.resolve}
              loadingLabel="Resolving…"
            >
              <CircleCheckIcon data-icon="inline-start" />
              Resolve incident
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Resolve this incident?</AlertDialogTitle>
              <AlertDialogDescription>
                A resolved incident is closed for good: its title, status,
                severity and assignees can&apos;t be changed, and it can&apos;t
                be reopened.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep open</AlertDialogCancel>
              <AlertDialogAction
                onClick={() =>
                  void send({ resolve: true }, () =>
                    resolveIncident(incident.id)
                  )
                }
              >
                Resolve incident
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <SaveStatus
          status={pending ? "saving" : savedAt ? "saved" : "idle"}
          lastSavedAt={savedAt}
        />
      </div>
    </div>
  )
}
