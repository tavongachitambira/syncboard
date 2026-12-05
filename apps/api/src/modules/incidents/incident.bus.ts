import { CommandBus } from "@workspace/chassis"
import { metrics } from "../../lib/metrics.js"
import { incidentHandlers, type IncidentCommands } from "./incident.commands.js"

// The incident domain's single entry point for changes. Routers send commands
// here; they do not know which handler runs, and handlers do not know who sent
// the command.
export const incidentBus = new CommandBus<IncidentCommands>(
  incidentHandlers,
  metrics
)
