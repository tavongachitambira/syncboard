import { Router, type Router as ExpressRouter } from "express"
import type { Request } from "express"
import {
  listNotificationsSchema,
  updateNotificationSchema,
} from "@workspace/shared"
import { parseInput } from "../../lib/validate.js"
import { authenticate } from "../../middleware/authenticate.js"
import { markAllRead, updateNotification } from "./notification.commands.js"
import { listNotifications } from "./notification.queries.js"

// Every member reads their own notifications, whatever their role; the caller's
// id is the only scope there is, so there is nothing to authorize beyond it.
export const notificationsRouter: ExpressRouter = Router()
notificationsRouter.use(authenticate)

const param = (req: Request, key: string): string => {
  const value = req.params[key]
  return typeof value === "string" ? value : ""
}

notificationsRouter.get("/", async (req, res) => {
  const input = parseInput(listNotificationsSchema, req.query)
  res.json({
    success: true,
    ...(await listNotifications(req.caller.sub, input)),
  })
})

notificationsRouter.post("/read-all", async (req, res) => {
  res.json({ success: true, data: await markAllRead(req.caller.sub) })
})

notificationsRouter.patch("/:notificationId", async (req, res) => {
  const input = parseInput(updateNotificationSchema, req.body ?? {})
  const data = await updateNotification(
    req.caller.sub,
    param(req, "notificationId"),
    input
  )
  res.json({ success: true, data })
})
