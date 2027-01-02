"use client"

import type { Ref } from "react"
import { updateIncidentSchema, type IncidentResponse } from "@workspace/shared"

import { InlineEdit } from "@components/inline-edit"
import { updateIncident } from "./api"

// The page heading, renamed in place. It takes an Edit button rather than a
// click on the text: everyone watching the incident sees the new name.
export function IncidentTitle({
  incident,
  canEdit,
  headingRef,
  onSaved,
  onFailed,
}: {
  incident: IncidentResponse
  canEdit: boolean
  headingRef: Ref<HTMLHeadingElement>
  onSaved: (updated: IncidentResponse) => void
  /** Returns what to say under the field. */
  onFailed: (error: unknown) => string
}) {
  async function rename(title: string) {
    // The version on screen, not the one from when the editor opened: a change
    // of status shouldn't block a rename. If the title itself has changed in
    // the meantime, the editor has said so before letting this through.
    const input = updateIncidentSchema.safeParse({
      title,
      version: incident.version,
    })
    if (!input.success) throw new Error("A title has 1 to 255 characters.")

    try {
      onSaved(await updateIncident(incident.id, input.data))
    } catch (error) {
      throw new Error(onFailed(error))
    }
  }

  return (
    <InlineEdit
      mode="explicit"
      label="Incident title"
      value={incident.title}
      maxLength={255}
      readOnly={!canEdit}
      onSave={rename}
      // Wrapped like the editor, not balanced, so lines don't jump on edit.
      renderText={(title) => (
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="rounded-sm text-wrap focus-ring"
        >
          {title}
        </h1>
      )}
      textClassName="text-xl font-semibold tracking-tight"
      className="-ms-2.25 w-fit max-w-full data-[editing=true]:w-full"
    />
  )
}
