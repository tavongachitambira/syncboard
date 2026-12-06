import { CacheAside, InMemoryCache } from "@workspace/chassis"
import { incidentSnapshot, uuid } from "@workspace/shared/testing"
import type { IncidentStatsResponse } from "@workspace/shared"
import { describe, expect, it } from "vitest"
import {
  DashboardComposer,
  type DashboardOptions,
  type DashboardSources,
} from "../../src/modules/bff/dashboard.composer.js"

const stats: IncidentStatsResponse = {
  total: 3,
  active: 2,
  byStatus: { OPEN: 1, INVESTIGATING: 1, MITIGATING: 0, RESOLVED: 1 },
  activeBySeverity: { LOW: 0, MEDIUM: 0, HIGH: 2, CRITICAL: 0 },
}
const incidents = [incidentSnapshot(), incidentSnapshot()]
const services = [{ id: uuid(), name: "payments" }]

type Part = "stats" | "activeIncidents" | "services" | "unreadNotifications"

function build(options: Partial<DashboardOptions> = {}) {
  const calls: Record<Part, number> = {
    stats: 0,
    activeIncidents: 0,
    services: 0,
    unreadNotifications: 0,
  }
  // What each source does when asked: answer (default), fail, or never answer.
  const behaviour: Partial<Record<Part, "fail" | "hang">> = {}
  const failures: string[] = []

  const run = <T>(part: Part, value: T): Promise<T> => {
    calls[part] += 1
    const mode = behaviour[part]
    if (mode === "fail") return Promise.reject(new Error(`${part} failed`))
    if (mode === "hang") return new Promise<T>(() => undefined)
    return Promise.resolve(value)
  }

  const sources: DashboardSources = {
    stats: () => run("stats", stats),
    activeIncidents: () => run("activeIncidents", incidents),
    services: () => run("services", services),
    unreadNotifications: () => run("unreadNotifications", 3),
  }
  const composer = new DashboardComposer(sources, {
    cache: new InMemoryCache(),
    strategy: new CacheAside(),
    ttlSeconds: 15,
    partTimeoutMs: 30,
    activeIncidentLimit: 10,
    onPartFailure: (part) => failures.push(part),
    ...options,
  })
  return { composer, calls, behaviour, failures }
}

const caller = { organizationId: uuid(), userId: uuid() }

describe("dashboard composer (API composition)", () => {
  it("answers one request from all four reads", async () => {
    const { composer } = build()

    expect(await composer.compose(caller)).toEqual({
      stats,
      activeIncidents: incidents,
      services,
      unreadNotifications: 3,
      degraded: [],
    })
  })

  it("serves the organization-wide parts from the cache but asks for the caller's own count every time", async () => {
    const { composer, calls } = build()

    await composer.compose(caller)
    await composer.compose(caller)

    expect(calls).toEqual({
      stats: 1,
      activeIncidents: 1,
      services: 1,
      unreadNotifications: 2,
    })
  })

  it("caches per organization", async () => {
    const { composer, calls } = build()

    await composer.compose(caller)
    await composer.compose({ ...caller, organizationId: uuid() })

    expect(calls.stats).toBe(2)
  })

  it("skips the cache when fresh data is required, and refreshes it for the next reader", async () => {
    const { composer, calls } = build()
    await composer.compose(caller)

    await composer.compose(caller, { fresh: true })
    await composer.compose(caller)

    expect(calls.stats).toBe(2)
  })

  describe("when a part is down", () => {
    it("shows the others and names what is missing", async () => {
      const { composer, behaviour, failures } = build()
      behaviour.stats = "fail"

      const dashboard = await composer.compose(caller)

      expect(dashboard).toEqual({
        stats: null,
        activeIncidents: incidents,
        services,
        unreadNotifications: 3,
        degraded: ["stats"],
      })
      expect(failures).toEqual(["stats"])
    })

    it("asks each part once, not once to check and again to recover", async () => {
      const { composer, calls, behaviour } = build()
      behaviour.services = "fail"

      await composer.compose(caller)

      expect(calls).toEqual({
        stats: 1,
        activeIncidents: 1,
        services: 1,
        unreadNotifications: 1,
      })
    })

    it("never caches the partial overview: the next request tries again", async () => {
      const { composer, calls, behaviour } = build()
      behaviour.stats = "fail"
      await composer.compose(caller)

      delete behaviour.stats
      const recovered = await composer.compose(caller)

      expect(recovered.degraded).toEqual([])
      expect(recovered.stats).toEqual(stats)
      expect(calls.stats).toBe(2)
      // And now the complete overview is cached.
      await composer.compose(caller)
      expect(calls.stats).toBe(2)
    })

    it("treats a part that is too slow as down, instead of holding up the page", async () => {
      const { composer, behaviour } = build({ partTimeoutMs: 20 })
      behaviour.activeIncidents = "hang"
      const startedAt = Date.now()

      const dashboard = await composer.compose(caller)

      expect(Date.now() - startedAt).toBeLessThan(500)
      expect(dashboard).toMatchObject({
        activeIncidents: null,
        degraded: ["activeIncidents"],
        stats,
      })
    })

    it("reports several missing parts together, in a stable order", async () => {
      const { composer, behaviour } = build()
      behaviour.services = "fail"
      behaviour.stats = "fail"

      expect((await composer.compose(caller)).degraded).toEqual([
        "stats",
        "services",
      ])
    })

    it("keeps the overview when only the caller's own count fails", async () => {
      const { composer, behaviour } = build()
      behaviour.unreadNotifications = "fail"

      expect(await composer.compose(caller)).toEqual({
        stats,
        activeIncidents: incidents,
        services,
        unreadNotifications: null,
        degraded: ["unreadNotifications"],
      })
    })

    it("serves everything it can when all parts are down", async () => {
      const { composer, behaviour } = build()
      for (const part of ["stats", "activeIncidents", "services"] as const) {
        behaviour[part] = "fail"
      }

      expect(await composer.compose(caller)).toEqual({
        stats: null,
        activeIncidents: null,
        services: null,
        unreadNotifications: 3,
        degraded: ["stats", "activeIncidents", "services"],
      })
    })
  })
})
