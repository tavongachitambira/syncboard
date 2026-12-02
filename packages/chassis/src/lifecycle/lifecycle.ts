import type { Logger } from "pino"
import type { ExceptionTracker } from "../observability/exception-tracker.ts"

export type LifecycleHook = {
  name: string
  start?: () => Promise<void> | void
  stop?: () => Promise<void> | void
}

export type LifecycleOptions = {
  logger: Logger
  tracker?: ExceptionTracker
  // Hard limit for the whole shutdown, drain included.
  shutdownTimeoutMs?: number
  // After readiness starts failing, wait this long before closing anything so
  // the load balancer has noticed and stopped sending new requests.
  drainDelayMs?: number
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

// Starts the parts of a service in order and stops them in reverse, so
// dependents stop before the things they depend on (the HTTP server before the
// database it queries). Shutdown is graceful: readiness flips first (draining),
// then hooks run, with a timer that forces the exit if something hangs.
export class Lifecycle {
  private readonly hooks: LifecycleHook[] = []
  private started: LifecycleHook[] = []
  private stopping: Promise<void> | undefined
  private shutdownFailed = false
  private isDraining = false

  constructor(private readonly options: LifecycleOptions) {}

  register(hook: LifecycleHook): this {
    this.hooks.push(hook)
    return this
  }

  // True once shutdown began. Readiness reports "not ready" while draining.
  get draining(): boolean {
    return this.isDraining
  }

  async start(): Promise<void> {
    for (const hook of this.hooks) {
      try {
        await hook.start?.()
        this.started.push(hook)
      } catch (error) {
        this.options.logger.fatal({ error, hook: hook.name }, "startup failed")
        // Release whatever did start, then let the caller decide how to exit.
        await this.stopHooks()
        throw error
      }
    }
  }

  stop(reason: string): Promise<void> {
    this.stopping ??= this.runStop(reason)
    return this.stopping
  }

  // SIGTERM/SIGINT start a graceful stop; a fatal process error starts the same
  // stop but exits non-zero. Returns a function that removes the listeners.
  installProcessHandlers(
    exit: (code: number) => void = (code) => process.exit(code)
  ): () => void {
    const { logger, tracker } = this.options
    const timeoutMs = this.options.shutdownTimeoutMs ?? 10_000

    const shutdown = (reason: string, forceFailure: boolean): void => {
      // Don't hang forever on a stuck connection.
      const forceExit = setTimeout(() => {
        logger.error("graceful shutdown timed out, exiting")
        exit(1)
      }, timeoutMs)
      forceExit.unref()

      void this.stop(reason).then(() => {
        exit(forceFailure || this.shutdownFailed ? 1 : 0)
      })
    }

    const onSignal = (signal: NodeJS.Signals): void => shutdown(signal, false)
    const onFatal =
      (source: string) =>
      (error: unknown): void => {
        tracker?.capture(error, { source })
        logger.fatal({ error, source }, "fatal process error")
        shutdown(source, true)
      }
    const onRejection = onFatal("unhandledRejection")
    const onException = onFatal("uncaughtException")

    process.on("SIGTERM", onSignal)
    process.on("SIGINT", onSignal)
    process.on("unhandledRejection", onRejection)
    process.on("uncaughtException", onException)

    return () => {
      process.off("SIGTERM", onSignal)
      process.off("SIGINT", onSignal)
      process.off("unhandledRejection", onRejection)
      process.off("uncaughtException", onException)
    }
  }

  private async runStop(reason: string): Promise<void> {
    const { logger, drainDelayMs = 0 } = this.options
    this.isDraining = true
    logger.info({ reason }, "shutting down")

    if (drainDelayMs > 0) await sleep(drainDelayMs)
    await this.stopHooks()
  }

  private async stopHooks(): Promise<void> {
    const toStop = [...this.started].reverse()
    this.started = []

    for (const hook of toStop) {
      try {
        await hook.stop?.()
      } catch (error) {
        // Keep stopping the rest: one failed hook must not leak the others.
        this.shutdownFailed = true
        this.options.logger.error(
          { error, hook: hook.name },
          "error during shutdown"
        )
      }
    }
  }
}
