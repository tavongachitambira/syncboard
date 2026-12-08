import { Router, type Router as ExpressRouter } from "express"
import { getContext } from "@workspace/chassis"
import { authenticate } from "../../middleware/authenticate.js"
import { dashboardComposer } from "./dashboard.js"

// Backend for the frontend: endpoints shaped by what a screen needs rather than
// by the resources behind it.
export const bffRouter: ExpressRouter = Router()
bffRouter.use(authenticate)

bffRouter.get("/dashboard", async (req, res) => {
  const data = await dashboardComposer.compose(
    { organizationId: req.caller.organizationId, userId: req.caller.sub },
    { fresh: getContext()?.consistency === "strong" }
  )
  res.json({ success: true, data })
})
