import { LogExceptionTracker } from "@workspace/chassis"
import { logger } from "./logger.js"
import { metrics } from "./metrics.js"

// Every unexpected failure is reported here. To send them to an external
// service, replace this one object with another ExceptionTracker.
export const exceptionTracker = new LogExceptionTracker(logger, metrics)
