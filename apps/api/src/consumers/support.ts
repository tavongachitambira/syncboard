import type { Prisma } from "@workspace/db"

// The organization may have been deleted (a failed registration that was rolled
// back, say) between an event being recorded and a consumer reaching it. The
// rows consumers write belong to an organization, so without one there is
// nothing to record, and the event is finished rather than retried.
export async function organizationExists(
  tx: Prisma.TransactionClient,
  organizationId: string
): Promise<boolean> {
  return (await tx.organization.count({ where: { id: organizationId } })) > 0
}
