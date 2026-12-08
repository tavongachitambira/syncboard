import { Router, type Router as ExpressRouter } from "express"
import type { Request } from "express"
import { authenticate } from "../../middleware/authenticate.js"
import { listActivities } from "./activity.queries.js"

export const activitiesRouter: ExpressRouter = Router({ mergeParams: true })

activitiesRouter.use(authenticate)

const param = (req: Request, name: string): string => {
  const value = req.params[name]
  return typeof value === "string" ? value : ""
}

activitiesRouter.get("/", async (req, res) => {
  const data = await listActivities(
    req.caller.organizationId,
    param(req, "incidentId")
  )
  res.json({ success: true, data })
})
