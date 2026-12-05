import { RefreshAhead } from "@workspace/chassis"
import { createCache } from "../../lib/infrastructure.js"
import { logger } from "../../lib/logger.js"
import {
  getIncidentStats,
  listActiveIncidents,
} from "../incidents/incident.queries.js"
import { countUnread } from "../notifications/notification.queries.js"
import { cachedServices } from "../services/services.cached.js"
import { DashboardComposer } from "./dashboard.composer.js"

// The dashboard is read on every page load by everyone in the organization, the
// textbook case for refresh-ahead: an entry about to expire is reloaded in the
// background, so nobody waits on a miss for data that is always wanted. The
// short TTL is the bound on how stale the overview can be; a caller that needs
// the latest (`X-Consistency: strong`) skips the cache.
export const dashboardComposer = new DashboardComposer(
  {
    stats: getIncidentStats,
    activeIncidents: listActiveIncidents,
    services: async (organizationId) =>
      (await cachedServices.listServices(organizationId)).map(
        ({ id, name }) => ({ id, name })
      ),
    unreadNotifications: countUnread,
  },
  {
    cache: createCache("dashboard"),
    strategy: new RefreshAhead({
      onRefreshError: (key, error) =>
        logger.warn({ error, key }, "dashboard refresh-ahead failed"),
    }),
    ttlSeconds: 15,
    partTimeoutMs: 2_000,
    activeIncidentLimit: 10,
    onPartFailure: (part, error) =>
      logger.warn({ error, part }, "dashboard part unavailable"),
  }
)
