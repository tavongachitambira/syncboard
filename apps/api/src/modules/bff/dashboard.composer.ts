import { withTimeout, type Cache, type CacheStrategy } from "@workspace/chassis"
import type {
  DashboardResponse,
  IncidentResponse,
  IncidentStatsResponse,
  ServiceSummary,
} from "@workspace/shared"

// Where each part of the dashboard comes from. The composer knows what the
// screen needs and none of how any part is produced.
export type DashboardSources = {
  stats(organizationId: string): Promise<IncidentStatsResponse>
  activeIncidents(
    organizationId: string,
    limit: number
  ): Promise<IncidentResponse[]>
  services(organizationId: string): Promise<ServiceSummary[]>
  unreadNotifications(userId: string): Promise<number>
}

export type DashboardOptions = {
  cache: Cache
  // How the organization-wide part is cached (refresh-ahead in production).
  strategy: CacheStrategy
  // How long the organization-wide part may be reused.
  ttlSeconds: number
  // A part slower than this is left out instead of holding up the page.
  partTimeoutMs: number
  activeIncidentLimit: number
  onPartFailure?: (part: string, error: unknown) => void
}

type Part<T> = { ok: true; value: T } | { ok: false }

// The parts every member of an organization sees the same way.
type Overview = {
  stats: IncidentStatsResponse
  activeIncidents: IncidentResponse[]
  services: ServiceSummary[]
}

type PartialOverview = {
  [Name in keyof Overview]: Overview[Name] | null
} & { degraded: string[] }

// API composition: one request for a screen that needs several reads. The
// composer calls each source in parallel and merges the answers, so the client
// makes one round trip instead of four and the server decides what to do when
// a part is down (show the rest and say what is missing) instead of every
// client improvising.
//
// The organization-wide parts are cached together, because they are what every
// dashboard load asks for and they are the same for everyone in the
// organization. The notification count is the caller's own and is not cached.
export class DashboardComposer {
  constructor(
    private readonly sources: DashboardSources,
    private readonly options: DashboardOptions
  ) {}

  async compose(
    caller: { organizationId: string; userId: string },
    options: { fresh?: boolean } = {}
  ): Promise<DashboardResponse> {
    const [overview, unread] = await Promise.all([
      this.overview(caller.organizationId, options.fresh === true),
      this.part("unreadNotifications", () =>
        this.sources.unreadNotifications(caller.userId)
      ),
    ])

    return {
      stats: overview.stats,
      activeIncidents: overview.activeIncidents,
      services: overview.services,
      unreadNotifications: unread.ok ? unread.value : null,
      degraded: unread.ok
        ? overview.degraded
        : [...overview.degraded, "unreadNotifications"],
    }
  }

  private async overview(
    organizationId: string,
    fresh: boolean
  ): Promise<PartialOverview> {
    const key = `dashboard:${organizationId}`
    const { cache, strategy, ttlSeconds } = this.options

    try {
      // All three parts or none: a half-empty overview must never be cached.
      const overview = fresh
        ? await this.loadOverview(organizationId)
        : await strategy.read({
            cache,
            key,
            ttlSeconds,
            load: () => this.loadOverview(organizationId),
          })
      if (fresh) await cache.set(key, overview, ttlSeconds)
      return { ...overview, degraded: [] }
    } catch {
      // At least one part failed; ask for each on its own so the others still
      // reach the screen. This path is not cached.
      return this.loadPartially(organizationId)
    }
  }

  private loadOverview(organizationId: string): Promise<Overview> {
    const { partTimeoutMs, activeIncidentLimit } = this.options
    return Promise.all([
      withTimeout(
        () => this.sources.stats(organizationId),
        partTimeoutMs,
        "stats"
      ),
      withTimeout(
        () => this.sources.activeIncidents(organizationId, activeIncidentLimit),
        partTimeoutMs,
        "activeIncidents"
      ),
      withTimeout(
        () => this.sources.services(organizationId),
        partTimeoutMs,
        "services"
      ),
    ]).then(([stats, activeIncidents, services]) => ({
      stats,
      activeIncidents,
      services,
    }))
  }

  private async loadPartially(
    organizationId: string
  ): Promise<PartialOverview> {
    const [stats, activeIncidents, services] = await Promise.all([
      this.part("stats", () => this.sources.stats(organizationId)),
      this.part("activeIncidents", () =>
        this.sources.activeIncidents(
          organizationId,
          this.options.activeIncidentLimit
        )
      ),
      this.part("services", () => this.sources.services(organizationId)),
    ])

    const degraded: string[] = []
    if (!stats.ok) degraded.push("stats")
    if (!activeIncidents.ok) degraded.push("activeIncidents")
    if (!services.ok) degraded.push("services")

    return {
      stats: stats.ok ? stats.value : null,
      activeIncidents: activeIncidents.ok ? activeIncidents.value : null,
      services: services.ok ? services.value : null,
      degraded,
    }
  }

  private async part<T>(
    name: string,
    load: () => Promise<T>
  ): Promise<Part<T>> {
    try {
      return {
        ok: true,
        value: await withTimeout(load, this.options.partTimeoutMs, name),
      }
    } catch (error) {
      this.options.onPartFailure?.(name, error)
      return { ok: false }
    }
  }
}
