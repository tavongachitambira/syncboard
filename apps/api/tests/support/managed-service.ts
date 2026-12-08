import { spawn, type ChildProcess } from "node:child_process"
import { createServer } from "node:net"
import { resolve } from "node:path"

// Starting and stopping the real services as child processes, for the component
// tests. Shared by the stack the global setup starts and by the tests that start
// a further process of their own.

const REPO_ROOT = resolve(import.meta.dirname, "../../../..")
const READY_TIMEOUT_MS = 60_000
const STOP_TIMEOUT_MS = 15_000

export function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      server.close(() => {
        if (typeof address === "object" && address !== null) {
          resolvePort(address.port)
        } else {
          reject(new Error("could not find a free port"))
        }
      })
    })
  })
}

// One service started the way an operator would: `node --import tsx <entry>`.
export class ManagedService {
  // Log lines at error level or above, and anything that looked like a crash.
  readonly errors: string[] = []
  private readonly child: ChildProcess
  private exitCode: number | null | undefined
  private readonly exited: Promise<void>
  private pending = ""

  constructor(
    readonly name: string,
    directory: string,
    env: Record<string, string>,
    entry = "src/server.ts"
  ) {
    this.child = spawn(process.execPath, ["--import", "tsx", entry], {
      cwd: resolve(REPO_ROOT, directory),
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    })
    this.child.stdout?.on("data", (chunk: Buffer) => this.read(chunk))
    this.child.stderr?.on("data", (chunk: Buffer) => this.read(chunk))
    this.exited = new Promise((resolveExit) => {
      this.child.once("exit", (code) => {
        this.exitCode = code
        resolveExit()
      })
    })
  }

  private read(chunk: Buffer): void {
    this.pending += chunk.toString()
    const lines = this.pending.split("\n")
    this.pending = lines.pop() ?? ""
    for (const line of lines) this.inspect(line)
  }

  private inspect(line: string): void {
    if (line.trim() === "") return
    try {
      const entry: unknown = JSON.parse(line)
      if (
        typeof entry === "object" &&
        entry !== null &&
        "level" in entry &&
        typeof entry.level === "number" &&
        entry.level >= 50
      ) {
        this.errors.push(line.slice(0, 2_000))
      }
    } catch {
      // Not a log line (a warning, a stack trace). Keep what looks like a crash.
      if (/\b(Error|Unhandled|ECONN|EADDRINUSE)\b/.test(line)) {
        this.errors.push(line.slice(0, 2_000))
      }
    }
  }

  async waitUntilReady(url: string): Promise<void> {
    const deadline = Date.now() + READY_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (this.exitCode !== undefined) {
        throw new Error(
          `${this.name} exited with code ${String(this.exitCode)} before it was ready:\n${this.errors.join("\n")}`
        )
      }
      try {
        const response = await fetch(`${url}/ready`)
        if (response.ok) return
      } catch {
        // Not listening yet.
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 200))
    }
    throw new Error(`${this.name} was not ready within ${READY_TIMEOUT_MS} ms`)
  }

  // SIGTERM is how an orchestrator stops it, so this also exercises graceful
  // shutdown: a process that does not exit in time is killed and reported.
  async stop(): Promise<void> {
    if (this.exitCode === undefined) {
      this.child.kill("SIGTERM")
      const timeout = setTimeout(() => {
        this.errors.push(
          `${this.name} did not stop within ${STOP_TIMEOUT_MS} ms`
        )
        this.child.kill("SIGKILL")
      }, STOP_TIMEOUT_MS)
      await this.exited
      clearTimeout(timeout)
    }
    if (this.pending !== "") this.inspect(this.pending)
  }
}
