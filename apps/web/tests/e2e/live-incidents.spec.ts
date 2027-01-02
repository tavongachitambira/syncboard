import type { Page, WebSocketRoute } from "@playwright/test"

import { unique } from "./support/api"
import {
  blockLiveUpdates,
  region,
  restoreLiveUpdates,
  waitForLive,
} from "./support/page"
import { expect, test } from "./support/test"

const OVERVIEW_READ = /\/bff\/dashboard$/
const LIST_READ = /\/incidents\?/

// Each page reads once on load and again once it is following. Waiting for both
// leaves later reads to the changes a test makes. Returns the count so far.
async function openAndFollow(
  page: Page,
  path: string,
  read: RegExp
): Promise<() => number> {
  let reads = 0
  page.on("response", (response) => {
    if (response.request().method() !== "GET") return
    if (read.test(response.url())) reads += 1
  })
  await page.goto(path)
  await waitForLive(page)
  await expect.poll(() => reads).toBeGreaterThanOrEqual(2)
  return () => reads
}

// A test's tab is always visible, so the page is told otherwise.
async function setVisibility(
  page: Page,
  state: "hidden" | "visible"
): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, "visibilityState", {
      value,
      configurable: true,
    })
    document.dispatchEvent(new Event("visibilitychange"))
  }, state)
}

// The connection starts on HTTP long-polling and moves to a WebSocket. Holds on
// to that WebSocket, once it is in use, so a test can break it.
async function tapSocket(page: Page): Promise<{ inUse?: WebSocketRoute }> {
  const tap: { inUse?: WebSocketRoute } = {}
  await page.routeWebSocket(/\/socket\//, (socket) => {
    const server = socket.connectToServer()
    socket.onMessage((message) => {
      server.send(message)
      // The client's last word when it has finished moving over.
      if (message === "5") tap.inUse = socket
    })
  })
  return tap
}

const onOverview = (page: Page, title: string) =>
  region(page, "Active incidents").getByRole("link", { name: title })

test("a newly declared incident appears on the overview", async ({
  page,
  actAs,
}) => {
  await openAndFollow(page, "/dashboard", OVERVIEW_READ)
  const engineer = await actAs("engineer")
  const incident = await engineer.createIncident({
    title: `Declared ${unique()}`,
  })

  await expect(onOverview(page, incident.title)).toBeVisible()
  await expect(page.getByText(`New incident: ${incident.title}`)).toBeVisible()
})

test("the list shows it too, if it matches the filters", async ({
  page,
  actAs,
}) => {
  const word = unique()
  await openAndFollow(page, `/dashboard/incidents?q=${word}`, LIST_READ)
  await expect(page.getByText("No incidents match")).toBeVisible()
  const engineer = await actAs("engineer")

  const other = await engineer.createIncident({ title: `Other ${unique()}` })
  await expect(page.getByText(`New incident: ${other.title}`)).toBeVisible()
  const matching = await engineer.createIncident({ title: `Matching ${word}` })

  await expect(page.getByRole("link", { name: matching.title })).toBeVisible()
  await expect(page.getByRole("link", { name: other.title })).toHaveCount(0)
})

test("changes made elsewhere show on the overview", async ({
  page,
  api,
  actAs,
}) => {
  const incident = await api.createIncident({ title: `Changing ${unique()}` })
  await openAndFollow(page, "/dashboard", OVERVIEW_READ)
  const engineer = await actAs("engineer")
  const renamed = `Renamed ${unique()}`
  const row = region(page, "Active incidents")
    .getByRole("row")
    .filter({ has: page.getByRole("link", { name: renamed }) })

  await engineer.update(incident.id, { title: renamed })
  await expect(row).toContainText("High")

  await engineer.update(incident.id, { severity: "CRITICAL" })
  await expect(row).toContainText("Critical")

  await engineer.resolve(incident.id)
  await expect(row).toHaveCount(0)
})

test("the list follows who an incident is assigned to", async ({
  page,
  api,
  actAs,
}) => {
  const word = unique()
  const incident = await api.createIncident({ title: `Assigned ${word}` })
  await openAndFollow(page, `/dashboard/incidents?mine=1&q=${word}`, LIST_READ)
  await expect(page.getByText("No incidents match")).toBeVisible()
  const engineer = await actAs("engineer")
  const link = page.getByRole("link", { name: incident.title })

  await engineer.assign(incident.id, "owner")
  await expect(link).toBeVisible()

  await engineer.unassign(incident.id, "owner")
  await expect(page.getByText("No incidents match")).toBeVisible()
})

test("a hidden tab reads nothing until it is shown", async ({ page, api }) => {
  const incident = await api.createIncident({ title: `Unseen ${unique()}` })
  const reads = await openAndFollow(page, "/dashboard", OVERVIEW_READ)
  await setVisibility(page, "hidden")
  const before = reads()

  const renamed = `Seen ${unique()}`
  await api.update(incident.id, { title: renamed })
  // Comfortably longer than the wait for a burst of news to end.
  await page.waitForTimeout(2_500)
  expect(reads()).toBe(before)

  await setVisibility(page, "visible")
  await expect(onOverview(page, renamed)).toBeVisible()
})

test("catches up after the network drops", async ({ page, actAs }) => {
  const socket = await tapSocket(page)
  await openAndFollow(page, "/dashboard", OVERVIEW_READ)
  await expect.poll(() => socket.inUse).toBeDefined()

  await blockLiveUpdates(page)
  await socket.inUse?.close()
  await expect(page.getByText("Reconnecting")).toBeVisible()
  const engineer = await actAs("engineer")
  const incident = await engineer.createIncident({
    title: `Dropped ${unique()}`,
  })
  await restoreLiveUpdates(page)

  await expect(onOverview(page, incident.title)).toBeVisible({
    timeout: 20_000,
  })
})

test("catches up after the server closes the connection", async ({
  page,
  actAs,
}) => {
  const socket = await tapSocket(page)
  await openAndFollow(page, "/dashboard", OVERVIEW_READ)
  await expect.poll(() => socket.inUse).toBeDefined()

  await blockLiveUpdates(page)
  // Socket.IO's "disconnect" packet, which the client does not retry by itself.
  socket.inUse?.send("41")
  await expect(page.getByText("Reconnecting")).toBeVisible()
  const engineer = await actAs("engineer")
  const incident = await engineer.createIncident({
    title: `Closed ${unique()}`,
  })
  await restoreLiveUpdates(page)

  await expect(onOverview(page, incident.title)).toBeVisible({
    timeout: 20_000,
  })
})
