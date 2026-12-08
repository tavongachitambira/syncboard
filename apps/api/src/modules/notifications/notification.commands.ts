import {
  NotificationStatus,
  type NotificationResponse,
  type UpdateNotificationInput,
} from "@workspace/shared"
import { AppError } from "../../lib/errors.js"
import { prisma } from "../../lib/prisma.js"
import { toNotificationResponse } from "./notification.queries.js"

// The recipient's side of notifications, write side: changing the state of
// their own items. Always scoped to the recipient, so someone else's
// notification is simply not found.

export async function updateNotification(
  recipientId: string,
  notificationId: string,
  input: UpdateNotificationInput
): Promise<NotificationResponse> {
  const now = new Date()

  // Scoped to the recipient: someone else's notification is simply not found.
  const { count } = await prisma.notification.updateMany({
    where: { id: notificationId, recipientId },
    data: { status: input.status },
  })
  if (count === 0) {
    throw new AppError("NOTIFICATION_NOT_FOUND", "Notification not found", 404)
  }

  // readAt is set once, the first time the item is read or archived.
  await prisma.notification.updateMany({
    where: { id: notificationId, recipientId, readAt: null },
    data: { readAt: now },
  })

  const row = await prisma.notification.findFirst({
    where: { id: notificationId, recipientId },
  })
  if (row === null) {
    throw new AppError("NOTIFICATION_NOT_FOUND", "Notification not found", 404)
  }
  return toNotificationResponse(row)
}

export async function markAllRead(
  recipientId: string
): Promise<{ updated: number }> {
  const { count } = await prisma.notification.updateMany({
    where: { recipientId, status: NotificationStatus.UNREAD },
    data: { status: NotificationStatus.READ, readAt: new Date() },
  })
  return { updated: count }
}
