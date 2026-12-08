import { createCachingProxy } from "@workspace/chassis"
import {
  ORGANIZATION_TTL_SECONDS,
  organizationCache,
  organizationKey,
} from "./organization.cache.js"
import {
  organizationService,
  type OrganizationService,
} from "./organization.service.js"

// Proxy: the organization (name, slug) is shown on every page and almost never
// changes, so reads are answered from the cache (cache-aside). Writes are not
// declared here: updateOrganization writes the cache itself, through.
export const cachedOrganization: OrganizationService = createCachingProxy(
  organizationService,
  organizationCache,
  {
    reads: {
      getOrganization: {
        key: organizationKey,
        ttlSeconds: ORGANIZATION_TTL_SECONDS,
      },
    },
  }
)
