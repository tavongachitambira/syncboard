import { LogExceptionTracker } from "@workspace/chassis"
import { logger } from "./logger.js"
import { metrics } from "./metrics.js"

// Every unexpected failure is reported here; swap this object to send them to
// an external service.
export const exceptionTracker = new LogExceptionTracker(logger, metrics)
