import { randomUUID } from "node:crypto"

import { PEOPLE, unique } from "./support/api"
import {
  blockLiveUpdates,
  choose,
  openIncident,
  region,
  waitForLive,
} from "./support/page"
import { expect, test } from "./support/test"

test("shows someone else's change without a reload", async ({
  page,
  api,
  actAs,
}) => {
  const incident = await api.createIncident({ title: `Live ${unique()}` })
  await openIncident(page, incident)
  await waitForLive(page)

  const admin = await actAs("admin")
  await admin.update(incident.id, { status: "MITIGATING" })

  await expect(page.getByRole("combobox", { name: "Status" })).toContainText(
    "Mitigating"
  )
  await expect(region(page, "Timeline")).toContainText(
    `${PEOPLE.admin.name} changed status from Open to Mitigating`
  )
})

test("never overwrites a change it has not seen", async ({
  page,
  api,
  actAs,
}) => {
  const incident = await api.createIncident({ title: `Stale ${unique()}` })
  await blockLiveUpdates(page)
  await openIncident(page, incident)

  const admin = await actAs("admin")
  await admin.update(incident.id, { status: "MITIGATING" })
  await choose(page, "Status", "Investigating")

  await expect(
    page.getByText("This incident changed while you were looking at it")
  ).toBeVisible()
  await expect(page.getByRole("combobox", { name: "Status" })).toContainText(
    "Mitigating"
  )
  expect((await api.incident(incident.id)).status).toBe("MITIGATING")
})

test("resolving can be backed out of", async ({ page, api }) => {
  const incident = await api.createIncident({ title: `Keep open ${unique()}` })
  await openIncident(page, incident)

  const resolve = page.getByRole("button", { name: "Resolve incident" })
  await resolve.click()
  await page.getByRole("button", { name: "Keep open" }).click()

  await expect(page.getByRole("alertdialog")).toHaveCount(0)
  await expect(resolve).toBeFocused()
  expect((await api.incident(incident.id)).status).toBe("OPEN")
})

test("says when there is no such incident", async ({ page }) => {
  await page.goto(`/dashboard/incidents/${randomUUID()}`)
  await expect(page.getByText("We can't find that incident")).toBeVisible()
  await expect(page.getByRole("link", { name: "All incidents" })).toBeVisible()
})

test.describe("as a viewer", () => {
  test.use({ role: "viewer" })

  test("can read an incident but not change it", async ({ page, api }) => {
    const incident = await api.createIncident({ title: `Read ${unique()}` })
    await openIncident(page, incident)

    await expect(region(page, "Response")).toContainText(
      "You have view-only access, so you can't change this incident."
    )
    await expect(page.getByRole("combobox", { name: "Status" })).toHaveCount(0)
    await expect(
      page.getByRole("button", { name: "Resolve incident" })
    ).toHaveCount(0)
  })
})
