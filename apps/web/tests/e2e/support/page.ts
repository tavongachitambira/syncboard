import { expect, type Locator, type Page } from "@playwright/test"
import type { IncidentResponse } from "@workspace/shared"

import { SOCKET_URL } from "./urls"

export const region = (page: Page, name: string): Locator =>
  page.getByRole("region", { name })

export async function openIncident(
  page: Page,
  incident: IncidentResponse
): Promise<void> {
  await page.goto(`/dashboard/incidents/${incident.id}`)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    incident.title
  )
}

// The page says "Live" once it follows the incident. A change made before that
// would not reach it.
export async function waitForLive(page: Page): Promise<void> {
  await expect(page.getByText("Live", { exact: true })).toBeVisible()
}

// For what only happens when an update never arrives.
export async function blockLiveUpdates(page: Page): Promise<void> {
  await page.route(`${SOCKET_URL}/**`, (route) => route.abort())
}

export async function restoreLiveUpdates(page: Page): Promise<void> {
  await page.unroute(`${SOCKET_URL}/**`)
}

export async function choose(
  page: Page,
  select: string,
  option: string
): Promise<void> {
  await page.getByRole("combobox", { name: select }).click()
  await page.getByRole("option", { name: option }).click()
}
