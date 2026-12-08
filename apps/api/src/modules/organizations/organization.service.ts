import { WriteThrough } from "@workspace/chassis"
import type {
  OrganizationResponse,
  UpdateOrganizationInput,
} from "@workspace/shared"
import { database } from "../../lib/database.js"
import { AppError } from "../../lib/errors.js"
import { unitOfWork } from "../../lib/events.js"
import { prisma } from "../../lib/prisma.js"
import {
  ORGANIZATION_TTL_SECONDS,
  organizationCache,
  organizationKey,
} from "./organization.cache.js"

function toResponse(org: {
  id: string
  name: string
  slug: string
  createdAt: Date
}): OrganizationResponse {
  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    createdAt: org.createdAt.toISOString(),
  }
}

const organizationNotFound = (): AppError =>
  new AppError("ORGANIZATION_NOT_FOUND", "Organization not found", 404)

// Write-through: a rename goes to the database and to the cache in one step,
// so the next read, which is served from the cache, already shows the new name
// instead of the old one until a TTL expires.
const writeThrough = new WriteThrough()

export const organizationService = {
  // Reads are answered from the cache by the proxy in organization.cached.ts;
  // this is the load behind a miss.
  getOrganization(organizationId: string): Promise<OrganizationResponse> {
    return database.read(organizationId, async (client) => {
      const org = await client.organization.findUnique({
        where: { id: organizationId },
      })
      if (org === null) throw organizationNotFound()
      return toResponse(org)
    })
  },

  async updateOrganization(
    organizationId: string,
    actorId: string,
    input: UpdateOrganizationInput
  ): Promise<OrganizationResponse> {
    // The primary: the value cached below must not start from a lagging replica.
    const current = await prisma.organization.findUnique({
      where: { id: organizationId },
    })
    if (current === null) throw organizationNotFound()

    // Only the name can change, so what is cached is exactly what is stored.
    const next: OrganizationResponse = {
      ...toResponse(current),
      name: input.name,
    }

    await writeThrough.write({
      cache: organizationCache,
      key: organizationKey(organizationId),
      ttlSeconds: ORGANIZATION_TTL_SECONDS,
      value: next,
      persist: async (value) => {
        await unitOfWork.run(async ({ tx, emit }) => {
          const row = await tx.organization.update({
            where: { id: organizationId },
            data: { name: value.name },
          })
          emit({
            type: "organization.updated",
            organizationId,
            aggregateType: "organization",
            aggregateId: organizationId,
            actorId,
            payload: { organization: toResponse(row) },
          })
        })
      },
    })
    return next
  },
}

export type OrganizationService = typeof organizationService
