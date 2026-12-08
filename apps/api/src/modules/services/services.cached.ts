import { createCachingProxy } from "@workspace/chassis"
import { createCache } from "../../lib/infrastructure.js"
import { servicesService, type ServicesService } from "./services.service.js"

const listKey = (organizationId: string): string => `services:${organizationId}`

// Proxy: the service catalogue is read on every incident form and dashboard and
// changes rarely, so the list is served from the cache (cache-aside) and any
// write drops it. The router uses this object exactly like the service itself.
// The TTL bounds how long a stale list can survive a dropped invalidation.
export const cachedServices: ServicesService = createCachingProxy(
  servicesService,
  createCache("services"),
  {
    reads: {
      listServices: { key: listKey, ttlSeconds: 60 },
    },
    writes: {
      createService: {
        invalidates: (organizationId) => [listKey(organizationId)],
      },
      updateService: {
        invalidates: (organizationId) => [listKey(organizationId)],
      },
      deleteService: {
        invalidates: (organizationId) => [listKey(organizationId)],
      },
    },
  }
)
