import type { Server } from "node:http"
import type { LifecycleHook } from "@workspace/chassis"
import type { Express } from "express"

export type HttpHookOptions = {
  name: string
  port: number
  // Built when the hook starts, so nothing is created before the dependencies
  // it uses are up.
  app: () => Express
  onListening?: () => void
}

// Lifecycle hook that serves an Express app and shuts it down gracefully:
// stop accepting connections, let requests already running finish, drop idle
// keep-alive connections that would otherwise hold the close open.
export function httpServerHook(options: HttpHookOptions): LifecycleHook {
  let server: Server | undefined

  return {
    name: options.name,

    start: () =>
      new Promise<void>((resolve, reject) => {
        const listening = options.app().listen(options.port, () => {
          options.onListening?.()
          resolve()
        })
        listening.once("error", reject)
        server = listening
      }),

    stop: async () => {
      const listening = server
      if (listening === undefined) return

      const closed = new Promise<void>((resolve, reject) => {
        listening.close((error) => (error ? reject(error) : resolve()))
      })
      const sweep = setInterval(() => listening.closeIdleConnections(), 100)
      try {
        await closed
      } finally {
        clearInterval(sweep)
      }
    },
  }
}
