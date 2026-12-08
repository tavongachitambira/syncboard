import { z } from "zod"
import { NotificationStatus } from "../types/user.ts"

export const listNotificationsSchema = z.object({
  status: z.enum(NotificationStatus).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})
export type ListNotificationsInput = z.infer<typeof listNotificationsSchema>

// PATCH /notifications/:id with no body marks the notification read.
export const updateNotificationSchema = z.object({
  status: z.enum(NotificationStatus).exclude(["UNREAD"]).default("READ"),
})
export type UpdateNotificationInput = z.infer<typeof updateNotificationSchema>
