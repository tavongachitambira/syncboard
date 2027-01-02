import { unique } from "./support/api"
import { region } from "./support/page"
import { expect, test } from "./support/test"

test("the overview lists what is open and drops what is resolved", async ({
  page,
  api,
}) => {
  // The API may answer the overview from a cache up to 15 seconds old.
  test.slow()
  const incident = await api.createIncident({ title: `Overview ${unique()}` })
  const listed = region(page, "Active incidents").getByRole("link", {
    name: incident.title,
  })
  const reloaded = async (count: number) => {
    await page.reload()
    await expect(
      region(page, "Active incidents").getByRole("table")
    ).toBeVisible()
    await expect(listed).toHaveCount(count, { timeout: 1_000 })
  }

  await page.goto("/dashboard")
  await expect(() => reloaded(1)).toPass({ timeout: 40_000 })

  await api.resolve(incident.id)
  await expect(() => reloaded(0)).toPass({ timeout: 40_000 })
})
