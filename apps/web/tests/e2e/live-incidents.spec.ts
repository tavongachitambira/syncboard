import type { Page, WebSocketRoute } from "@playwright/test"

import { unique } from "./support/api"
import { blockLiveUpdates, region, restoreLiveUpdates } from "./support/page"
import { expect, test } from "./support/test"

const OVERVIEW_READ = /\/bff\/dashboard$/
const LIST_READ = /\/incidents\?/

// Neither page says when it is following, but each reads again once it is, so
// after the second read a change will reach it.
async function openAndFollow(
  page: Page,
  path: string,
  read: RegExp
): Promise<void> {
  let reads = 0
  page.on("response", (response) => {
    if (response.request().method() !== "GET") return
    if (read.test(response.url())) reads += 1
  })
  await page.goto(path)
  await expect.poll(() => reads).toBeGreaterThanOrEqual(2)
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

test("catches up after the network drops", async ({ page, actAs }) => {
  const socket = await tapSocket(page)
  await openAndFollow(page, "/dashboard", OVERVIEW_READ)
  await expect.poll(() => socket.inUse).toBeDefined()

  await blockLiveUpdates(page)
  await socket.inUse?.close()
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
  const engineer = await actAs("engineer")
  const incident = await engineer.createIncident({
    title: `Closed ${unique()}`,
  })
  await restoreLiveUpdates(page)

  await expect(onOverview(page, incident.title)).toBeVisible({
    timeout: 20_000,
  })
})
