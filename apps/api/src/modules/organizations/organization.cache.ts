import { createCache } from "../../lib/infrastructure.js"

// Shared by the read path (organization.cached.ts) and the write path
// (organization.service.ts), which must agree on where an organization lives.
export const organizationCache = createCache("organizations")

export const organizationKey = (organizationId: string): string =>
  `organization:${organizationId}`

// Short on purpose: a rename write-through can lose a race against another
// rename of the same organization and leave the older name cached until this
// expires.
export const ORGANIZATION_TTL_SECONDS = 120
