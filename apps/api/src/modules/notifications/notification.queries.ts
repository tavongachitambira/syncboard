import {
  NotificationStatus,
  type ListNotificationsInput,
  type NotificationResponse,
  type PaginationMeta,
} from "@workspace/shared"
import { z } from "zod"
import { prisma } from "../../lib/prisma.js"
import type { Prisma } from "@workspace/db"

// The recipient's side of notifications, read side. Notifications are created
// by the notification consumer (see notification.service.ts); nothing here
// creates one.
//
// These use the primary database, not a replica: a user who marks an item read
// and reloads the list must not see it unread again.

const payloadSchema = z.record(z.string(), z.unknown())

type NotificationRow = Prisma.NotificationGetPayload<object>

export function toNotificationResponse(
  row: NotificationRow
): NotificationResponse {
  const payload = payloadSchema.safeParse(row.payload)
  return {
    id: row.id,
    type: row.type,
    payload: payload.success ? payload.data : {},
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    readAt: row.readAt?.toISOString() ?? null,
  }
}

export async function listNotifications(
  recipientId: string,
  input: ListNotificationsInput
): Promise<{ data: NotificationResponse[]; pagination: PaginationMeta }> {
  const where: Prisma.NotificationWhereInput = {
    recipientId,
    // Archived items are out of the inbox unless asked for.
    status: input.status ?? { not: NotificationStatus.ARCHIVED },
  }

  const [total, rows] = await Promise.all([
    prisma.notification.count({ where }),
    prisma.notification.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (input.page - 1) * input.limit,
      take: input.limit,
    }),
  ])

  return {
    data: rows.map(toNotificationResponse),
    pagination: {
      page: input.page,
      limit: input.limit,
      total,
      pages: Math.ceil(total / input.limit),
    },
  }
}

// Unread items, for the badge on the bell.
export function countUnread(recipientId: string): Promise<number> {
  return prisma.notification.count({
    where: { recipientId, status: NotificationStatus.UNREAD },
  })
}
