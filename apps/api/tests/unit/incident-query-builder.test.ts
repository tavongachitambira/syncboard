import { listIncidentsSchema } from "@workspace/shared"
import { uuid } from "@workspace/shared/testing"
import { describe, expect, it } from "vitest"
import { IncidentQueryBuilder } from "../../src/modules/incidents/incident.query-builder.js"

describe("incident query builder", () => {
  const organizationId = uuid()

  it("is tenant-scoped from the start, with nothing else added", () => {
    const query = new IncidentQueryBuilder(organizationId).build()

    expect(query.where).toEqual({ organizationId })
    expect(query).toMatchObject({ skip: 0, take: 20 })
  })

  it("leaves out criteria that were not given", () => {
    const query = new IncidentQueryBuilder(organizationId)
      .withStatus(undefined)
      .withSeverity(undefined)
      .forService(undefined)
      .assignedTo(undefined)
      .titleContains(undefined)
      .build()

    expect(query.where).toEqual({ organizationId })
  })

  it("adds each criterion that was given", () => {
    const serviceId = uuid()
    const userId = uuid()

    const query = new IncidentQueryBuilder(organizationId)
      .withStatus("OPEN")
      .withSeverity("HIGH")
      .forService(serviceId)
      .assignedTo(userId)
      .titleContains("checkout")
      .build()

    expect(query.where).toEqual({
      organizationId,
      status: "OPEN",
      severity: "HIGH",
      serviceId,
      assignees: { some: { userId } },
      title: { contains: "checkout", mode: "insensitive" },
    })
  })

  it("never lets a criterion replace the tenant scope", () => {
    const query = new IncidentQueryBuilder(organizationId)
      .withStatus("OPEN")
      .build()

    expect(query.where.organizationId).toBe(organizationId)
  })

  it("orders by most recently updated unless asked otherwise, with a unique tiebreaker", () => {
    expect(new IncidentQueryBuilder(organizationId).build().orderBy).toEqual([
      { updatedAt: "desc" },
      { id: "asc" },
    ])
  })

  it("adds the id tiebreaker to a requested sort so tied rows page stably", () => {
    const query = new IncidentQueryBuilder(organizationId)
      .sortedBy("severity", "asc")
      .build()

    expect(query.orderBy).toEqual([{ severity: "asc" }, { id: "asc" }])
  })

  it.each([
    [1, 20, 0],
    [2, 20, 20],
    [3, 5, 10],
  ])("page %i of %i skips %i", (page, limit, skip) => {
    expect(
      new IncidentQueryBuilder(organizationId).page(page, limit).build()
    ).toMatchObject({ skip, take: limit })
  })

  it("turns a validated request into a query in one call", () => {
    const input = listIncidentsSchema.parse({
      status: "INVESTIGATING",
      sort: "createdAt",
      order: "asc",
      page: "3",
      limit: "10",
    })

    const query = IncidentQueryBuilder.fromInput(organizationId, input).build()

    expect(query).toEqual({
      where: { organizationId, status: "INVESTIGATING" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      skip: 20,
      take: 10,
    })
  })
})
