import { describe, expect, it } from "vitest"
import { Saga } from "../../src/sagas/saga.js"
import { rejection } from "../support/thrown.js"

type Undo = { organizationId: string }

function sagaOf(log: string[], failCompensationOf?: string) {
  const step = (name: string) => ({
    name,
    execute: () => {
      log.push(`do ${name}`)
      return Promise.resolve()
    },
    compensate: () => {
      if (name === failCompensationOf) {
        return Promise.reject(new Error(`cannot undo ${name}`))
      }
      log.push(`undo ${name}`)
      return Promise.resolve()
    },
  })

  return new Saga<Undo, Undo>(
    "test-saga",
    [step("a"), step("b"), step("c")],
    (data) =>
      typeof data === "object" &&
      data !== null &&
      "organizationId" in data &&
      typeof data.organizationId === "string"
        ? { organizationId: data.organizationId }
        : null
  )
}

describe("saga compensation", () => {
  it("undoes only the steps that started, last first, reporting progress", async () => {
    const log: string[] = []
    const progress: number[] = []

    await sagaOf(log).undo({ organizationId: "o" }, 2, (left) => {
      progress.push(left)
      return Promise.resolve()
    })

    expect(log).toEqual(["undo b", "undo a"])
    expect(progress).toEqual([1, 0])
  })

  it("does nothing for a saga that never started a step", async () => {
    const log: string[] = []

    await sagaOf(log).undo({ organizationId: "o" }, 0, () => Promise.resolve())

    expect(log).toEqual([])
  })

  it("stops at a compensation that fails, so a later run resumes below the last step undone", async () => {
    const log: string[] = []
    const progress: number[] = []

    await expect(
      sagaOf(log, "b").undo({ organizationId: "o" }, 3, (left) => {
        progress.push(left)
        return Promise.resolve()
      })
    ).rejects.toThrow("cannot undo b")

    expect(log).toEqual(["undo c"])
    expect(progress).toEqual([2])
  })

  it("rebuilds what to undo from stored data, and refuses data it cannot read", async () => {
    const log: string[] = []
    const saga = sagaOf(log)

    await saga.undoFromData({ organizationId: "o" }, 1, () => Promise.resolve())
    expect(log).toEqual(["undo a"])

    const error = await rejection(() =>
      saga.undoFromData({ unexpected: true }, 1, () => Promise.resolve())
    )
    expect(error).toMatchObject({
      message: "Saga data for test-saga cannot be read",
    })
  })
})
