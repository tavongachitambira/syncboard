import type { Page } from "@playwright/test"

import { PASSWORD, unique } from "./support/api"
import { choose } from "./support/page"
import { expect, test } from "./support/test"
import { API_URL, WEB_URL } from "./support/urls"

const searchBox = (page: Page) =>
  page.getByRole("searchbox", { name: "Search incidents by title" })

// One link per row: its title.
const titles = (page: Page) =>
  page.getByRole("table", { name: "Incidents" }).getByRole("link")

test("search and filters narrow the list and live in the address", async ({
  page,
  api,
}) => {
  const word = unique()
  await api.createIncident({ title: `${word} database`, severity: "CRITICAL" })
  await api.createIncident({ title: `${word} queue`, severity: "LOW" })
  const cache = await api.createIncident({
    title: `${word} cache`,
    severity: "CRITICAL",
  })
  await api.update(cache.id, { status: "INVESTIGATING" })

  await page.goto("/dashboard/incidents")
  await searchBox(page).fill(word)
  await expect(titles(page)).toHaveCount(3)

  await choose(page, "Severity", "Critical")
  await expect(titles(page)).toHaveCount(2)
  await choose(page, "Status", "Investigating")
  await expect(titles(page)).toHaveText([`${word} cache`])

  // The same view after a reload, which is also how a shared link opens.
  await expect(page).toHaveURL(
    new RegExp(`q=${word}&severity=CRITICAL&status=INVESTIGATING`)
  )
  await page.reload()
  await expect(searchBox(page)).toHaveValue(word)
  await expect(titles(page)).toHaveText([`${word} cache`])

  await page.getByRole("button", { name: "Clear filters" }).click()
  await expect(searchBox(page)).toHaveValue("")
  await expect(page).toHaveURL(/\/dashboard\/incidents$/)
})

test.describe("as someone with work assigned", () => {
  test.use({ role: "engineer" })

  test("can narrow the list to their own incidents", async ({ page, api }) => {
    const word = unique()
    await api.createIncident({
      title: `${word} mine`,
      assignees: ["engineer"],
    })
    await api.createIncident({ title: `${word} theirs`, assignees: ["admin"] })

    await page.goto(`/dashboard/incidents?q=${word}`)
    await expect(titles(page)).toHaveCount(2)
    await page.getByRole("button", { name: "Assigned to me" }).click()
    await expect(titles(page)).toHaveText([`${word} mine`])
  })
})

test("long results are split into pages", async ({ page, api }) => {
  const word = unique()
  // One more than a page holds. The oldest ends up alone on the second.
  await api.createIncident({ title: `${word} first` })
  for (let number = 1; number <= 20; number++) {
    await api.createIncident({ title: `${word} later ${number}` })
  }

  await page.goto(`/dashboard/incidents?q=${word}`)
  await expect(titles(page)).toHaveCount(20)
  const pages = page.getByRole("navigation", { name: "Incident pages" })
  await pages.getByRole("link", { name: "Next page" }).click()
  await expect(page).toHaveURL(/page=2/)
  await expect(titles(page)).toHaveText([`${word} first`])
})

test("says when nothing matches, and offers a way back", async ({ page }) => {
  await page.goto(`/dashboard/incidents?q=${unique()}`)
  const empty = page.locator('[data-slot="empty-state"]')
  await expect(empty).toContainText("No incidents match")
  await empty.getByRole("button", { name: "Clear filters" }).click()
  await expect(searchBox(page)).toHaveValue("")
  await expect(titles(page).first()).toBeVisible()
})

test.describe("in a new organization", () => {
  test.use({ role: null })

  test("starts empty and needs a service before the first incident", async ({
    page,
    context,
  }) => {
    const name = unique()
    const registered = await context.request.post(`${API_URL}/auth/register`, {
      headers: { Origin: WEB_URL },
      data: {
        email: `${name}@example.com`,
        password: PASSWORD,
        displayName: "New Owner",
        organizationName: name,
      },
    })
    expect(registered.status(), await registered.text()).toBe(201)

    await page.goto("/dashboard/incidents")
    await expect(page.getByText("No incidents yet")).toBeVisible()

    await page.getByRole("link", { name: "New incident" }).first().click()
    await page.getByLabel("Service name").fill("Search")
    await page.getByRole("button", { name: "Add service" }).click()

    // The only service there is comes already chosen.
    await expect(page.getByRole("combobox", { name: "Service" })).toHaveText(
      "Search"
    )
    await page.getByLabel("Title").fill("First incident")
    await page.getByRole("radio", { name: "Low" }).click()
    await page.getByRole("button", { name: "Create incident" }).click()
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "First incident"
    )
  })
})
