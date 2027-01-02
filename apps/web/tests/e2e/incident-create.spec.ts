import { unique } from "./support/api"
import { expect, test } from "./support/test"
import { API_URL } from "./support/urls"

const createButton = { name: "Create incident" }

test("asks for what is missing before sending anything", async ({ page }) => {
  const sent: string[] = []
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/incidents")) {
      sent.push(request.url())
    }
  })

  await page.goto("/dashboard/incidents/new")
  await page.getByRole("button", createButton).click()

  await expect(page.getByText("Enter a title.")).toBeVisible()
  await expect(page.getByText("Choose a severity.")).toBeVisible()
  await expect(page.getByLabel("Title")).toBeFocused()
  expect(sent).toEqual([])
})

test("sending again after a lost answer opens one incident, not two", async ({
  page,
  api,
}) => {
  const title = `Lost answer ${unique()}`
  let lost = false
  await page.route(`${API_URL}/incidents`, async (route) => {
    if (lost || route.request().method() !== "POST") return route.fallback()
    lost = true
    // The server gets it and acts on it; the browser never hears back.
    await route.fetch()
    await route.abort()
  })

  await page.goto("/dashboard/incidents/new")
  await page.getByLabel("Title").fill(title)
  await page.getByRole("radio", { name: "Medium" }).click()
  await page.getByRole("button", createButton).click()
  await expect(
    page.getByText("We couldn't confirm the incident was created")
  ).toBeVisible()

  await page.getByRole("button", createButton).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(title)
  expect(await api.search(title)).toHaveLength(1)
})

test.describe("as a viewer", () => {
  test.use({ role: "viewer" })

  test("is not offered a new incident", async ({ page }) => {
    await page.goto("/dashboard/incidents")
    await expect(
      page.getByRole("table", { name: "Incidents" }).getByRole("link").first()
    ).toBeVisible()
    await expect(page.getByRole("link", { name: "New incident" })).toHaveCount(
      0
    )

    await page.goto("/dashboard/incidents/new")
    await expect(page.getByText("You have view-only access")).toBeVisible()
    await expect(page.getByRole("button", createButton)).toHaveCount(0)
  })
})
