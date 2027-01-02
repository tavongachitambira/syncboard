"use client"

import { useRef, useState, type ReactNode } from "react"
import { XIcon } from "lucide-react"
import {
  assignMemberSchema,
  ErrorCode,
  type IncidentResponse,
} from "@workspace/shared"

import { Avatar, AvatarFallback, getInitials } from "@components/avatar"
import { Banner } from "@components/banner"
import { Button } from "@components/button"
import { Combobox } from "@components/combobox"
import { SaveStatus } from "@components/save-status"
import { useResource } from "@/hooks/use-resource"
import { ApiError } from "@/lib/api"
import { assignMember, listMembers, unassignMember } from "./api"
import { canRespond } from "./permissions"

type Assignee = IncidentResponse["assignees"][number]

type Props = {
  incident: IncidentResponse
  userId: string
  onSaved: (updated: IncidentResponse) => void
  onFailed: (error: unknown) => void
}

export function IncidentAssignees({
  canEdit,
  ...props
}: Props & { canEdit: boolean }) {
  return canEdit ? (
    <EditableAssignees {...props} />
  ) : (
    <AssigneeList assignees={props.incident.assignees} userId={props.userId} />
  )
}

function AssigneeList({
  assignees,
  userId,
  action,
}: {
  assignees: Assignee[]
  userId: string
  action?: (assignee: Assignee) => ReactNode
}) {
  if (assignees.length === 0) {
    return <p className="text-muted-foreground">No one is assigned.</p>
  }

  return (
    <ul className="flex flex-col gap-1">
      {assignees.map((assignee) => (
        <li key={assignee.id} className="flex min-h-8 items-center gap-2.5">
          <Avatar size="sm" aria-hidden="true">
            <AvatarFallback seed={assignee.id}>
              {getInitials(assignee.displayName)}
            </AvatarFallback>
          </Avatar>
          <span className="min-w-0 flex-1 break-words">
            {assignee.displayName}
            {assignee.id === userId ? (
              <span className="text-muted-foreground"> (you)</span>
            ) : null}
          </span>
          {action?.(assignee)}
        </li>
      ))}
    </ul>
  )
}

function EditableAssignees({ incident, userId, onSaved, onFailed }: Props) {
  const members = useResource("members", listMembers)
  // One change at a time: each answer carries the whole incident, so two in
  // flight could arrive out of order and undo each other on screen.
  const [pending, setPending] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState<Date | null>(null)
  const picker = useRef<HTMLDivElement>(null)

  async function send(
    memberId: string,
    request: () => Promise<IncidentResponse>
  ) {
    if (pending) return
    setPending(memberId)
    setSavedAt(null)
    try {
      onSaved(await request())
      setSavedAt(new Date())
    } catch (error) {
      // That person has left the organization since the team was read.
      if (
        error instanceof ApiError &&
        error.code === ErrorCode.MEMBER_NOT_FOUND
      ) {
        members.reload()
      }
      onFailed(error)
    } finally {
      setPending(null)
    }
  }

  function add(memberId: string) {
    const input = assignMemberSchema.safeParse({ memberId })
    if (!input.success) return
    void send(memberId, () => assignMember(incident.id, input.data))
  }

  function remove(memberId: string, button: HTMLButtonElement) {
    void send(memberId, async () => {
      const updated = await unassignMember(incident.id, memberId)
      // The button is about to disappear. Don't leave a keyboard user at the
      // top of the page.
      if (document.activeElement === button) {
        const target = picker.current?.querySelector<HTMLElement>("button")
        ;(target ?? picker.current)?.focus()
      }
      return updated
    })
  }

  const assigned = new Set(incident.assignees.map((assignee) => assignee.id))
  // As on the create form, only people who can act on an incident are offered.
  const options = members.data
    ?.filter((member) => canRespond(member.role) && !assigned.has(member.id))
    .map((member) => ({
      value: member.id,
      label:
        member.id === userId
          ? `${member.displayName} (you)`
          : member.displayName,
    }))
  const placeholder = !options
    ? "Loading your team…"
    : options.length === 0
      ? "No one left to assign"
      : "Add an assignee"

  return (
    <div className="flex flex-col gap-3">
      <AssigneeList
        assignees={incident.assignees}
        userId={userId}
        action={(assignee) => (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove ${assignee.displayName}`}
            loading={pending === assignee.id}
            onClick={(event) => remove(assignee.id, event.currentTarget)}
          >
            {pending === assignee.id ? null : <XIcon />}
          </Button>
        )}
      />

      <div ref={picker} tabIndex={-1} className="rounded-control focus-ring">
        {!options && members.error ? (
          <Banner
            variant="error"
            action={
              <Button variant="outline" size="sm" onClick={members.reload}>
                Retry
              </Button>
            }
          >
            Couldn&apos;t load your team.
          </Banner>
        ) : (
          // Stays mounted with nobody left to add, so focus isn't dropped.
          <Combobox
            aria-label="Add an assignee"
            placeholder={placeholder}
            searchPlaceholder="Search your team"
            emptyLabel="No one by that name"
            options={options ?? []}
            value={null}
            onValueChange={add}
            disabled={!options?.length || pending !== null}
          />
        )}
      </div>

      <SaveStatus
        // Tucked into the card's padding: its row is empty until a change.
        className="-my-1 justify-end"
        status={pending ? "saving" : savedAt ? "saved" : "idle"}
        lastSavedAt={savedAt}
      />
    </div>
  )
}
