// Renaming and assigning from the incident page.
import type { Page } from "@playwright/test"

import { PEOPLE, unique } from "./support/api"
import { openIncident, region, waitForLive } from "./support/page"
import { expect, test } from "./support/test"

const heading = (page: Page) => page.getByRole("heading", { level: 1 })
const editTitle = (page: Page) =>
  page.getByRole("button", { name: "Edit Incident title" })
const titleBox = (page: Page) =>
  page.getByRole("textbox", { name: "Incident title" })

test("renames an incident in place", async ({ page, api }) => {
  const incident = await api.createIncident({ title: `Rename ${unique()}` })
  await openIncident(page, incident)

  await editTitle(page).click()
  await titleBox(page).fill(`${incident.title} in eu-west`)
  await titleBox(page).press("Enter")

  await expect(heading(page)).toHaveText(`${incident.title} in eu-west`)
  await expect(editTitle(page)).toBeFocused()
  await expect(region(page, "Timeline")).toContainText("renamed it from")
  expect((await api.incident(incident.id)).title).toBe(
    `${incident.title} in eu-west`
  )
})

test("leaving the field never overwrites a rename made meanwhile", async ({
  page,
  api,
  actAs,
}) => {
  const incident = await api.createIncident({ title: `Race ${unique()}` })
  await openIncident(page, incident)
  await waitForLive(page)
  await editTitle(page).click()
  await titleBox(page).fill("My wording")

  const admin = await actAs("admin")
  await admin.update(incident.id, { title: "Their wording" })
  await expect(
    page.getByText("changed to “Their wording” while you were editing")
  ).toBeVisible()

  await titleBox(page).blur()
  await expect(titleBox(page)).toHaveValue("My wording")
  expect((await api.incident(incident.id)).title).toBe("Their wording")

  // Saving on purpose still can.
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(titleBox(page)).toHaveCount(0)
  await expect(heading(page)).toHaveText("My wording")
  await expect
    .poll(async () => (await api.incident(incident.id)).title)
    .toBe("My wording")
})

test("adds and removes responders", async ({ page, api }) => {
  const incident = await api.createIncident({ title: `Assign ${unique()}` })
  await openIncident(page, incident)
  const assignees = region(page, "Assignees")
  const add = assignees.getByRole("combobox", { name: "Add an assignee" })
  await expect(assignees).toContainText("No one is assigned.")

  await add.click()
  // Viewers can't respond, so they aren't offered.
  await expect(
    page.getByRole("option", { name: PEOPLE.viewer.name })
  ).toHaveCount(0)
  await page.getByRole("option", { name: PEOPLE.admin.name }).click()
  await expect(assignees.getByRole("listitem")).toContainText(PEOPLE.admin.name)
  await expect(add).toBeFocused()

  await assignees
    .getByRole("button", { name: `Remove ${PEOPLE.admin.name}` })
    .click()
  await expect(assignees).toContainText("No one is assigned.")
  await expect(region(page, "Timeline")).toContainText(
    `unassigned ${PEOPLE.admin.name}`
  )
  expect((await api.incident(incident.id)).assignees).toEqual([])
})

test.describe("as a viewer", () => {
  test.use({ role: "viewer" })

  test("can't rename an incident or change who is on it", async ({
    page,
    api,
  }) => {
    const incident = await api.createIncident({
      title: `Look ${unique()}`,
      assignees: ["engineer"],
    })
    await openIncident(page, incident)

    const assignees = region(page, "Assignees")
    await expect(assignees).toContainText(PEOPLE.engineer.name)
    await expect(assignees.getByRole("button")).toHaveCount(0)
    await expect(assignees.getByRole("combobox")).toHaveCount(0)
    await expect(editTitle(page)).toHaveCount(0)
  })
})
