import { noopMetrics, type MetricsSink } from "../observability/metrics.ts"

// The commands a bus knows, by name, with what each takes and returns.
export type CommandMap = Record<string, { input: unknown; result: unknown }>

// One handler per command. Because this is a mapped type over the command
// names, a bus cannot be built with a command missing its handler.
export type CommandHandlers<Commands extends CommandMap> = {
  [Name in keyof Commands]: (
    input: Commands[Name]["input"]
  ) => Promise<Commands[Name]["result"]>
}

// Command + Mediator. Each change a caller can ask for is a named command with
// typed input, and the bus is the only thing callers talk to. A router does not
// import a handler, and handlers do not import each other, so the set of
// operations can grow, be wrapped (metrics here, retries or authorization
// later) or be moved to another process without touching its callers.
export class CommandBus<Commands extends CommandMap> {
  constructor(
    private readonly handlers: CommandHandlers<Commands>,
    private readonly metrics: MetricsSink = noopMetrics
  ) {}

  async execute<Name extends keyof Commands & string>(
    name: Name,
    input: Commands[Name]["input"]
  ): Promise<Commands[Name]["result"]> {
    const startedAt = performance.now()
    let outcome = "ok"
    try {
      return await this.handlers[name](input)
    } catch (error) {
      outcome = "failed"
      throw error
    } finally {
      this.metrics.count("commands_total", { command: name, outcome })
      this.metrics.observe(
        "command_duration_seconds",
        (performance.now() - startedAt) / 1000,
        { command: name }
      )
    }
  }
}
