import type {
  CreateServiceInput,
  ServiceResponse,
  UpdateServiceInput,
} from "@workspace/shared"
import { database } from "../../lib/database.js"
import { AppError, ConflictError } from "../../lib/errors.js"
import { unitOfWork } from "../../lib/events.js"
import {
  isForeignKeyViolation,
  isUniqueViolation,
} from "../../lib/prisma-errors.js"

function toServiceResponse(s: {
  id: string
  organizationId: string
  name: string
  description: string | null
  ownerId: string
  createdAt: Date
  updatedAt: Date
}): ServiceResponse {
  return {
    id: s.id,
    organizationId: s.organizationId,
    name: s.name,
    description: s.description,
    ownerId: s.ownerId,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  }
}

const nameTaken = (): AppError =>
  new AppError(
    "SERVICE_NAME_TAKEN",
    "A service with that name already exists",
    409
  )

const serviceNotFound = (): AppError =>
  new AppError("SERVICE_NOT_FOUND", "Service not found", 404)

// The service catalogue. An object of async methods (not loose functions) so it
// can be wrapped by a caching proxy with the same type; see services.cached.ts.
export const servicesService = {
  listServices(organizationId: string): Promise<ServiceResponse[]> {
    return database.read(organizationId, async (client) => {
      const services = await client.service.findMany({
        where: { organizationId },
        orderBy: { name: "asc" },
      })
      return services.map(toServiceResponse)
    })
  },

  createService(
    organizationId: string,
    ownerId: string,
    input: CreateServiceInput
  ): Promise<ServiceResponse> {
    return unitOfWork.run(async ({ tx, emit }) => {
      const existing = await tx.service.findFirst({
        where: { organizationId, name: input.name },
        select: { id: true },
      })
      if (existing !== null) throw nameTaken()

      try {
        const row = await tx.service.create({
          data: {
            organizationId,
            ownerId,
            name: input.name,
            description: input.description ?? null,
          },
        })

        const service = toServiceResponse(row)
        emit({
          type: "service.created",
          organizationId,
          aggregateType: "service",
          aggregateId: service.id,
          actorId: ownerId,
          payload: { service },
        })
        return service
      } catch (error) {
        // Two requests can pass the check above at the same time; the unique
        // (organizationId, name) index is what actually decides.
        if (isUniqueViolation(error)) throw nameTaken()
        throw error
      }
    })
  },

  updateService(
    organizationId: string,
    serviceId: string,
    actorId: string,
    input: UpdateServiceInput
  ): Promise<ServiceResponse> {
    return unitOfWork.run(async ({ tx, emit }) => {
      const existing = await tx.service.findFirst({
        where: { id: serviceId, organizationId },
        select: { id: true },
      })
      if (existing === null) throw serviceNotFound()

      try {
        const row = await tx.service.update({
          where: { id: serviceId },
          data: {
            ...(input.name !== undefined && { name: input.name }),
            ...(input.description !== undefined && {
              description: input.description,
            }),
          },
        })

        const service = toServiceResponse(row)
        emit({
          type: "service.updated",
          organizationId,
          aggregateType: "service",
          aggregateId: serviceId,
          actorId,
          payload: { service },
        })
        return service
      } catch (error) {
        // Renaming onto an existing name hits the unique (organizationId, name)
        // index; that used to surface as a 500.
        if (isUniqueViolation(error)) throw nameTaken()
        throw error
      }
    })
  },

  deleteService(
    organizationId: string,
    serviceId: string,
    actorId: string
  ): Promise<void> {
    return unitOfWork.run(async ({ tx, emit }) => {
      const existing = await tx.service.findFirst({
        where: { id: serviceId, organizationId },
        select: { id: true },
      })
      if (existing === null) throw serviceNotFound()

      try {
        await tx.service.delete({ where: { id: serviceId } })
      } catch (error) {
        // Incident.serviceId is NoAction, so a service that still has incidents
        // cannot be deleted (database-design.md: Service -> Incidents is
        // Restrict).
        if (isForeignKeyViolation(error)) {
          throw new ConflictError(
            "This service still has incidents and cannot be deleted."
          )
        }
        throw error
      }

      emit({
        type: "service.deleted",
        organizationId,
        aggregateType: "service",
        aggregateId: serviceId,
        actorId,
        payload: { serviceId },
      })
    })
  },
}

export type ServicesService = typeof servicesService
