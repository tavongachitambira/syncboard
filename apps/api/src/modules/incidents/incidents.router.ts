import { Router, type Router as ExpressRouter } from "express"
import type { Request } from "express"
import {
  assignMemberSchema,
  createIncidentSchema,
  listIncidentsSchema,
  updateIncidentSchema,
} from "@workspace/shared"
import { respondIdempotently } from "../../lib/idempotency-http.js"
import { parseInput } from "../../lib/validate.js"
import { authenticate } from "../../middleware/authenticate.js"
import { authorize } from "../../middleware/authorize.js"
import { incidentBus } from "./incident.bus.js"
import {
  getIncident,
  getIncidentHistory,
  getIncidentStats,
  listIncidents,
} from "./incident.queries.js"

export const incidentsRouter: ExpressRouter = Router()
incidentsRouter.use(authenticate)

const param = (req: Request, key: string): string => {
  const value = req.params[key]
  return typeof value === "string" ? value : ""
}

// Reads go to the query side (incident.queries.ts), changes go through the
// command bus: the router knows the shape of the request and nothing about how
// either side is carried out.

incidentsRouter.get("/", async (req, res) => {
  const input = parseInput(listIncidentsSchema, req.query)
  res.json({
    success: true,
    ...(await listIncidents(req.caller.organizationId, input)),
  })
})

// Counts per status and per severity, kept up to date by the stats consumer
// (a denormalised read model) instead of counted from incidents on every call.
// Registered before /:incidentId so "stats" is not taken for an id.
incidentsRouter.get("/stats", async (req, res) => {
  const data = await getIncidentStats(req.caller.organizationId)
  res.json({ success: true, data })
})

// Safe to repeat: send an Idempotency-Key and a retry after a lost response
// returns the first incident instead of creating a second.
incidentsRouter.post("/", authorize("ENGINEER"), async (req, res) => {
  const input = parseInput(createIncidentSchema, req.body)

  await respondIdempotently(
    req,
    res,
    { operation: "POST /incidents", input },
    async () => ({
      status: 201,
      body: {
        success: true,
        data: await incidentBus.execute("createIncident", {
          organizationId: req.caller.organizationId,
          actorId: req.caller.sub,
          data: input,
        }),
      },
    })
  )
})

incidentsRouter.get("/:incidentId", async (req, res) => {
  const data = await getIncident(
    req.caller.organizationId,
    param(req, "incidentId")
  )
  res.json({ success: true, data })
})

// The incident's timeline replayed from its activity rows, checked against the
// stored state. `consistent` is false when they disagree (see `differences`).
incidentsRouter.get("/:incidentId/history", async (req, res) => {
  const data = await getIncidentHistory(
    req.caller.organizationId,
    param(req, "incidentId")
  )
  res.json({ success: true, data })
})

incidentsRouter.patch(
  "/:incidentId",
  authorize("ENGINEER"),
  async (req, res) => {
    const data = await incidentBus.execute("updateIncident", {
      organizationId: req.caller.organizationId,
      incidentId: param(req, "incidentId"),
      actorId: req.caller.sub,
      data: parseInput(updateIncidentSchema, req.body),
    })
    res.json({ success: true, data })
  }
)

incidentsRouter.post(
  "/:incidentId/resolve",
  authorize("ENGINEER"),
  async (req, res) => {
    const data = await incidentBus.execute("resolveIncident", {
      organizationId: req.caller.organizationId,
      incidentId: param(req, "incidentId"),
      actorId: req.caller.sub,
    })
    res.json({ success: true, data })
  }
)

incidentsRouter.post(
  "/:incidentId/assignments",
  authorize("ENGINEER"),
  async (req, res) => {
    const { memberId } = parseInput(assignMemberSchema, req.body)
    const data = await incidentBus.execute("assignMember", {
      organizationId: req.caller.organizationId,
      incidentId: param(req, "incidentId"),
      actorId: req.caller.sub,
      memberId,
    })
    res.status(201).json({ success: true, data })
  }
)

incidentsRouter.delete(
  "/:incidentId/assignments/:memberId",
  authorize("ENGINEER"),
  async (req, res) => {
    const data = await incidentBus.execute("unassignMember", {
      organizationId: req.caller.organizationId,
      incidentId: param(req, "incidentId"),
      actorId: req.caller.sub,
      memberId: param(req, "memberId"),
    })
    res.json({ success: true, data })
  }
)
