import type { Prisma } from "@workspace/db"
import type {
  IncidentStatus,
  ListIncidentsInput,
  Severity,
} from "@workspace/shared"

export type IncidentQuery = {
  where: Prisma.IncidentWhereInput
  orderBy: Prisma.IncidentOrderByWithRelationInput[]
  skip: number
  take: number
}

// Builder: assembles the Prisma query for the incident list one criterion at a
// time. Each criterion is optional and ignored when absent, so the caller
// passes what the request had without a chain of `if`s, and the rules that
// are not about any one filter (always scoped to the organization, always a
// unique tiebreaker in the ordering) are applied in one place.
export class IncidentQueryBuilder {
  private readonly where: Prisma.IncidentWhereInput
  private orderBy: Prisma.IncidentOrderByWithRelationInput[] = []
  private skip = 0
  private take = 20

  // Every query is tenant-scoped from the start; there is no way to build one
  // that is not.
  constructor(organizationId: string) {
    this.where = { organizationId }
  }

  withStatus(status: IncidentStatus | undefined): this {
    if (status !== undefined) this.where.status = status
    return this
  }

  withSeverity(severity: Severity | undefined): this {
    if (severity !== undefined) this.where.severity = severity
    return this
  }

  forService(serviceId: string | undefined): this {
    if (serviceId !== undefined) this.where.serviceId = serviceId
    return this
  }

  assignedTo(userId: string | undefined): this {
    if (userId !== undefined) this.where.assignees = { some: { userId } }
    return this
  }

  titleContains(text: string | undefined): this {
    if (text !== undefined) {
      this.where.title = { contains: text, mode: "insensitive" }
    }
    return this
  }

  sortedBy(
    field: ListIncidentsInput["sort"],
    direction: ListIncidentsInput["order"]
  ): this {
    // `severity` has only four distinct values, so ties are the norm; without
    // a unique tiebreaker Postgres may order tied rows differently from one
    // page to the next, repeating or skipping incidents.
    this.orderBy = [{ [field]: direction }, { id: "asc" }]
    return this
  }

  page(page: number, limit: number): this {
    this.skip = (page - 1) * limit
    this.take = limit
    return this
  }

  build(): IncidentQuery {
    return {
      where: this.where,
      orderBy:
        this.orderBy.length > 0
          ? this.orderBy
          : [{ updatedAt: "desc" }, { id: "asc" }],
      skip: this.skip,
      take: this.take,
    }
  }

  // The usual route from a validated request to a query.
  static fromInput(
    organizationId: string,
    input: ListIncidentsInput
  ): IncidentQueryBuilder {
    return new IncidentQueryBuilder(organizationId)
      .withStatus(input.status)
      .withSeverity(input.severity)
      .forService(input.serviceId)
      .assignedTo(input.assignee)
      .titleContains(input.q)
      .sortedBy(input.sort, input.order)
      .page(input.page, input.limit)
  }
}
