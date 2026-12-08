import { SagaOrchestrator } from "../sagas/saga.js"
import { logger } from "./logger.js"
import { metrics } from "./metrics.js"
import { prisma } from "./prisma.js"

// Sagas are registered with it where the runtime starts (bootstrap/runtime.ts),
// so the recovery sweep knows how to clean up each type.
export const sagaOrchestrator = new SagaOrchestrator({
  prisma,
  metrics,
  logger,
})
