import type { Page } from "@playwright/test"

import { PEOPLE, unique } from "./support/api"
import { openIncident, region, waitForLive } from "./support/page"
import { expect, test } from "./support/test"
import { API_URL } from "./support/urls"

const section = (page: Page) => region(page, "Comments")
const comments = (page: Page) => section(page).getByRole("listitem")
const box = (page: Page) =>
  section(page).getByRole("textbox", { name: "Add a comment" })
const editBox = (page: Page) =>
  section(page).getByRole("textbox", { name: "Edit your comment" })
const post = (page: Page) =>
  section(page).getByRole("button", { name: "Comment", exact: true })
const edit = (page: Page) =>
  section(page).getByRole("button", { name: /^Edit your comment from/ })
const remove = (page: Page) =>
  section(page).getByRole("button", { name: /^Delete .* comment from/ })

test("posts comments, which stay and show on the timeline", async ({
  page,
  api,
}) => {
  const incident = await api.createIncident({ title: `Talk ${unique()}` })
  await openIncident(page, incident)
  await expect(section(page)).toContainText("No comments yet.")

  await box(page).fill("Rolling back the last deploy.")
  await post(page).click()
  await expect(comments(page)).toContainText("Rolling back the last deploy.")
  await expect(comments(page)).toContainText(PEOPLE.owner.name)
  await expect(box(page)).toHaveValue("")
  await expect(region(page, "Timeline")).toContainText("added a comment")

  // Enter writes a new line; with the modifier it sends.
  await box(page).fill("Error rate:")
  await box(page).press("Enter")
  await box(page).pressSequentially("back to normal.")
  await box(page).press("ControlOrMeta+Enter")
  await expect(comments(page)).toHaveCount(2)
  await expect(comments(page).nth(1)).toContainText(
    "Error rate:\nback to normal.",
    { useInnerText: true }
  )
  await expect(box(page)).toBeFocused()

  await page.reload()
  await expect(comments(page)).toHaveCount(2)
})

test("asks for something to say before sending anything", async ({
  page,
  api,
}) => {
  const incident = await api.createIncident({ title: `Empty ${unique()}` })
  const sent: string[] = []
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/comments")) {
      sent.push(request.url())
    }
  })
  await openIncident(page, incident)

  await box(page).fill("   ")
  await post(page).click()

  await expect(section(page)).toContainText("Write something first.")
  await expect(box(page)).toBeFocused()
  expect(sent).toEqual([])
})

test("rewords your own comment, or leaves it as it was", async ({
  page,
  api,
}) => {
  const incident = await api.createIncident({ title: `Edit ${unique()}` })
  await api.comment(incident.id, "Looks like the cache.")
  await openIncident(page, incident)

  await edit(page).click()
  await expect(editBox(page)).toHaveValue("Looks like the cache.")
  await expect(editBox(page)).toBeFocused()
  await editBox(page).fill("Never mind")
  await editBox(page).press("Escape")
  await expect(comments(page)).toContainText("Looks like the cache.")
  await expect(edit(page)).toBeFocused()

  await edit(page).click()
  await editBox(page).fill("It was the connection pool.")
  await section(page).getByRole("button", { name: "Save" }).click()
  await expect(comments(page)).toContainText("It was the connection pool.")
  await expect(editBox(page)).toHaveCount(0)
  await expect(edit(page)).toBeFocused()
  expect(await api.comments(incident.id)).toMatchObject([
    { content: "It was the connection pool." },
  ])
})

test("deletes a comment only once it is confirmed", async ({ page, api }) => {
  const incident = await api.createIncident({ title: `Delete ${unique()}` })
  await api.comment(incident.id, "Wrong channel, sorry.")
  await openIncident(page, incident)

  await remove(page).click()
  await page.getByRole("button", { name: "Keep comment" }).click()
  await expect(remove(page)).toBeFocused()
  await expect(comments(page)).toHaveCount(1)

  await remove(page).click()
  await page.getByRole("button", { name: "Delete comment" }).click()
  await expect(section(page)).toContainText("No comments yet.")
  await expect(page.getByText("Comment deleted")).toBeVisible()
  // The button is gone; a keyboard user stays in the section.
  await expect(section(page).locator(":focus")).toHaveCount(1)
  expect(await api.comments(incident.id)).toEqual([])
})

test("keeps the draft when the answer is lost", async ({ page, api }) => {
  const incident = await api.createIncident({ title: `Lost ${unique()}` })
  await page.route(
    `${API_URL}/incidents/${incident.id}/comments`,
    async (route) => {
      if (route.request().method() !== "POST") return route.fallback()
      // The server gets it and acts on it; the browser never hears back.
      await route.fetch()
      await route.abort()
    }
  )
  await openIncident(page, incident)

  await box(page).fill("Paging the database team.")
  await post(page).click()

  await expect(section(page)).toContainText(
    "We couldn't confirm your comment was posted."
  )
  // The list says which it was, and nothing typed is thrown away.
  await expect(comments(page)).toContainText("Paging the database team.")
  await expect(box(page)).toHaveValue("Paging the database team.")
})

test("follows what others write, reword and remove", async ({
  page,
  api,
  actAs,
}) => {
  const incident = await api.createIncident({ title: `Follow ${unique()}` })
  await openIncident(page, incident)
  await waitForLive(page)
  const admin = await actAs("admin")

  const comment = await admin.comment(incident.id, "Failing over now.")
  await expect(comments(page)).toContainText("Failing over now.")
  await expect(comments(page)).toContainText(PEOPLE.admin.name)

  await admin.editComment(comment, "Failed over.")
  await expect(comments(page)).toContainText("Failed over.")

  await admin.deleteComment(comment)
  await expect(section(page)).toContainText("No comments yet.")
})

test("can still be discussed once resolved", async ({ page, api }) => {
  const incident = await api.createIncident({ title: `After ${unique()}` })
  await api.resolve(incident.id)
  await openIncident(page, incident)

  await box(page).fill("Write-up to follow.")
  await post(page).click()
  await expect(comments(page)).toContainText("Write-up to follow.")
})

test.describe("as an engineer", () => {
  test.use({ role: "engineer" })

  test("can change only their own comments", async ({ page, api, actAs }) => {
    const incident = await api.createIncident({ title: `Mine ${unique()}` })
    await api.comment(incident.id, "From the owner")
    const engineer = await actAs("engineer")
    await engineer.comment(incident.id, "From the engineer")
    await openIncident(page, incident)

    const theirs = comments(page).filter({ hasText: "From the owner" })
    const mine = comments(page).filter({ hasText: "From the engineer" })
    await expect(mine.getByRole("button")).toHaveText(["Edit", "Delete"])
    await expect(theirs.getByRole("button")).toHaveCount(0)
  })

  test("keeps what was typed when the comment is deleted meanwhile", async ({
    page,
    api,
    actAs,
  }) => {
    const incident = await api.createIncident({ title: `Gone ${unique()}` })
    const engineer = await actAs("engineer")
    const comment = await engineer.comment(incident.id, "First thoughts")
    await openIncident(page, incident)
    await waitForLive(page)
    await edit(page).click()
    await editBox(page).fill("Second, much longer thoughts")

    await api.deleteComment(comment)

    await expect(section(page)).toContainText(
      "This comment was deleted while you were editing it."
    )
    await expect(editBox(page)).toHaveValue("Second, much longer thoughts")
    await expect(
      section(page).getByRole("button", { name: "Save" })
    ).toHaveCount(0)
    await section(page).getByRole("button", { name: "Discard" }).click()
    await expect(section(page)).toContainText("No comments yet.")
  })
})

test.describe("as an admin", () => {
  test.use({ role: "admin" })

  test("can remove anyone's comment but not reword it", async ({
    page,
    api,
    actAs,
  }) => {
    const incident = await api.createIncident({ title: `Theirs ${unique()}` })
    const engineer = await actAs("engineer")
    await engineer.comment(incident.id, "From the engineer")
    await openIncident(page, incident)

    await expect(comments(page).getByRole("button")).toHaveText(["Delete"])
    await remove(page).click()
    await page.getByRole("button", { name: "Delete comment" }).click()
    await expect(section(page)).toContainText("No comments yet.")
    expect(await api.comments(incident.id)).toEqual([])
  })
})

test.describe("as a viewer", () => {
  test.use({ role: "viewer" })

  test("can read comments but not write them", async ({ page, api }) => {
    const incident = await api.createIncident({ title: `Quiet ${unique()}` })
    await api.comment(incident.id, "Visible to everyone")
    await openIncident(page, incident)

    await expect(comments(page)).toContainText("Visible to everyone")
    await expect(section(page)).toContainText(
      "You have view-only access, so you can't comment."
    )
    await expect(section(page).getByRole("textbox")).toHaveCount(0)
    await expect(section(page).getByRole("button")).toHaveCount(0)
  })
})
