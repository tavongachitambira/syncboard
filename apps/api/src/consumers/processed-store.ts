import type { ProcessedStore } from "@workspace/chassis"
import type { Prisma, PrismaClient } from "@workspace/db"

// The idempotent consumer's "already done" ledger, in Postgres so that the
// marker commits in the same transaction as the consumer's own writes. A crash
// cannot leave an effect without its marker (the effect would be applied twice
// on redelivery) or a marker without its effect (the message would be lost).
export class PrismaProcessedStore implements ProcessedStore<Prisma.TransactionClient> {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly timeoutMs = 15_000
  ) {}

  runOnce(
    consumer: string,
    messageId: string,
    work: (tx: Prisma.TransactionClient) => Promise<void>
  ): Promise<boolean> {
    return this.prisma.$transaction(
      async (tx) => {
        // INSERT ... ON CONFLICT DO NOTHING. Two deliveries racing for the same
        // message serialize on the primary key: the second waits for the first
        // to finish, then sees the row and reports a duplicate (or, if the first
        // rolled back, inserts it and does the work).
        const claimed = await tx.processedMessage.createMany({
          data: [{ consumer, messageId }],
          skipDuplicates: true,
        })
        if (claimed.count === 0) return false

        await work(tx)
        return true
      },
      { timeout: this.timeoutMs }
    )
  }
}
