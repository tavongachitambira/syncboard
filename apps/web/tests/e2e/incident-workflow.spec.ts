import { PASSWORD, PEOPLE, unique } from "./support/api"
import { choose, region } from "./support/page"
import { expect, test } from "./support/test"

test.use({ role: null })

// The workflow in apps/docs/architecture/testing-strategy.md, through the
// interface alone: sign in, report, assign, update the status, resolve.
test("an engineer reports an incident, works it and resolves it", async ({
  page,
}) => {
  const title = `Checkout errors ${unique()}`

  await page.goto("/dashboard/incidents")
  await expect(page).toHaveURL(/\/login$/)
  await page.getByLabel("Email").fill(PEOPLE.engineer.email)
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page).toHaveURL(/\/dashboard$/)

  await region(page, "Active incidents")
    .getByRole("link", { name: "New incident" })
    .click()
  await page.getByLabel("Title").fill(title)
  await page.getByRole("radio", { name: "Critical" }).click()
  await choose(page, "Service", "Payments API")
  await page.getByRole("checkbox", { name: PEOPLE.admin.name }).check()
  await page.getByRole("button", { name: "Create incident" }).click()

  const heading = page.getByRole("heading", { level: 1 })
  const timeline = region(page, "Timeline")
  await expect(heading).toHaveText(title)
  await expect(timeline).toContainText("opened the incident")

  await choose(page, "Status", "Investigating")
  await expect(timeline).toContainText(
    "changed status from Open to Investigating"
  )
  await choose(page, "Severity", "High")
  await expect(timeline).toContainText("changed severity from Critical to High")

  await page.getByRole("button", { name: "Resolve incident" }).click()
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Resolve incident" })
    .click()
  await expect(region(page, "Response")).toContainText(
    "This incident is resolved. It can no longer be changed."
  )
  await expect(timeline).toContainText("resolved the incident")
  await expect(
    page.getByRole("button", { name: "Resolve incident" })
  ).toHaveCount(0)

  // Gone from what needs attention, still findable with who worked on it.
  await page.getByRole("link", { name: "Overview" }).click()
  const active = region(page, "Active incidents")
  await expect(active).toHaveAttribute("aria-busy", "false")
  await expect(active.getByRole("link", { name: title })).toHaveCount(0)

  await page.getByRole("link", { name: "Incidents", exact: true }).click()
  await page
    .getByRole("searchbox", { name: "Search incidents by title" })
    .fill(title)
  const row = page
    .getByRole("table", { name: "Incidents" })
    .getByRole("row")
    .filter({ hasText: title })
  await expect(row).toContainText("Resolved")
  await expect(row).toContainText(PEOPLE.admin.name)
})
