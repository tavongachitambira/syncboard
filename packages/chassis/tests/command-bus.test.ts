import { describe, expect, it } from "vitest"
import { CommandBus } from "../src/messaging/command-bus.ts"
import type { MetricsSink } from "../src/observability/metrics.ts"

type Commands = {
  add: { input: { a: number; b: number }; result: number }
  fail: { input: { reason: string }; result: never }
}

function recordingMetrics() {
  const counts: { name: string; labels: Record<string, string> | undefined }[] =
    []
  const sink: MetricsSink = {
    count: (name, labels) => {
      counts.push({ name, labels })
    },
    gauge: () => undefined,
    observe: () => undefined,
  }
  return { sink, counts }
}

describe("CommandBus", () => {
  it("routes a command to its handler and returns the result", async () => {
    const bus = new CommandBus<Commands>({
      add: async ({ a, b }) => a + b,
      fail: async ({ reason }) => {
        throw new Error(reason)
      },
    })
    expect(await bus.execute("add", { a: 2, b: 3 })).toBe(5)
  })

  it("passes a handler's failure to the caller and records the outcome", async () => {
    const { sink, counts } = recordingMetrics()
    const bus = new CommandBus<Commands>(
      {
        add: async ({ a, b }) => a + b,
        fail: async ({ reason }) => {
          throw new Error(reason)
        },
      },
      sink
    )

    await bus.execute("add", { a: 1, b: 1 })
    await expect(bus.execute("fail", { reason: "boom" })).rejects.toThrow(
      "boom"
    )

    expect(counts).toEqual([
      { name: "commands_total", labels: { command: "add", outcome: "ok" } },
      {
        name: "commands_total",
        labels: { command: "fail", outcome: "failed" },
      },
    ])
  })
})
