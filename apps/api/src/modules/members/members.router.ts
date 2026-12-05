import { Router, type Router as ExpressRouter } from "express"
import type { Request } from "express"
import { inviteMemberSchema, updateRoleSchema } from "@workspace/shared"
import { parseInput } from "../../lib/validate.js"
import { authenticate } from "../../middleware/authenticate.js"
import { authorize } from "../../middleware/authorize.js"
import { cachedMembers as members } from "./members.cached.js"

export const membersRouter: ExpressRouter = Router()

const memberId = (req: Request): string => {
  const value = req.params["memberId"]
  return typeof value === "string" ? value : ""
}

membersRouter.use(authenticate)

membersRouter.get("/", async (req, res) => {
  const data = await members.listMembers(req.caller.organizationId)
  res.json({ success: true, data })
})

membersRouter.post("/invite", authorize("ADMIN"), async (req, res) => {
  const input = parseInput(inviteMemberSchema, req.body)
  const data = await members.inviteMember(
    req.caller.organizationId,
    req.caller.sub,
    input
  )
  res.status(201).json({ success: true, data })
})

membersRouter.patch("/:memberId/role", authorize("ADMIN"), async (req, res) => {
  const input = parseInput(updateRoleSchema, req.body)
  const data = await members.updateMemberRole(
    req.caller.organizationId,
    memberId(req),
    req.caller.sub,
    input
  )
  res.json({ success: true, data })
})

membersRouter.delete("/:memberId", authorize("ADMIN"), async (req, res) => {
  await members.removeMember(
    req.caller.organizationId,
    memberId(req),
    req.caller.sub
  )
  res.status(204).send()
})
