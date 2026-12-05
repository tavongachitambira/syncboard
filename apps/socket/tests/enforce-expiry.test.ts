import { SocketEvents } from "@workspace/shared"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  enforceExpiry,
  type ExpirableSocket,
} from "../src/middleware/enforce-expiry.js"

const START = new Date("2026-12-05T10:00:00.000Z")
const startSeconds = START.getTime() / 1000

function fakeSocket(exp: number) {
  const guards: ((packet: unknown, next: (error?: Error) => void) => void)[] =
    []
  const onDisconnect: (() => void)[] = []
  const log: string[] = []

  const socket: ExpirableSocket = {
    caller: { exp },
    emit: (event) => {
      log.push(`emit ${event}`)
    },
    disconnect: (close) => {
      log.push(`disconnect ${String(close)}`)
    },
    once: (_event, listener) => {
      onDisconnect.push(listener)
    },
    use: (guard) => {
      guards.push(guard)
    },
  }

  return {
    socket,
    log,
    // What a client does: send an event through the registered guards.
    receiveEvent: (): boolean => {
      let passed = false
      for (const guard of guards) {
        guard(["incident.join"], () => {
          passed = true
        })
      }
      return passed
    },
    clientLeaves: (): void => {
      for (const listener of onDisconnect) listener()
    },
  }
}

describe("enforceExpiry", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(START)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("closes an idle connection at the token's expiry, telling the client", () => {
    const { socket, log } = fakeSocket(startSeconds + 60)
    enforceExpiry(socket)

    vi.advanceTimersByTime(59_999)
    expect(log).toEqual([])

    vi.advanceTimersByTime(1)
    expect(log).toEqual([
      `emit ${SocketEvents.AUTH_EXPIRED}`,
      "disconnect true",
    ])
  })

  it("closes at once when the token is already expired", () => {
    const { socket, log } = fakeSocket(startSeconds - 10)
    enforceExpiry(socket)

    vi.advanceTimersByTime(0)

    expect(log).toEqual([
      `emit ${SocketEvents.AUTH_EXPIRED}`,
      "disconnect true",
    ])
  })

  it("does not fire after the client has gone", () => {
    const { socket, log, clientLeaves } = fakeSocket(startSeconds + 60)
    enforceExpiry(socket)

    clientLeaves()
    vi.advanceTimersByTime(120_000)

    expect(log).toEqual([])
  })

  it("lets events through while the token is valid", () => {
    const { socket, log, receiveEvent } = fakeSocket(startSeconds + 60)
    enforceExpiry(socket)

    vi.advanceTimersByTime(30_000)

    expect(receiveEvent()).toBe(true)
    expect(log).toEqual([])
  })

  it("refuses an event once the token has expired, even if the timer has not fired", () => {
    const { socket, log, receiveEvent } = fakeSocket(startSeconds + 60)
    enforceExpiry(socket)

    // The clock moves without timers running: a stalled event loop.
    vi.setSystemTime(new Date(START.getTime() + 61_000))

    expect(receiveEvent()).toBe(false)
    expect(log).toEqual([
      `emit ${SocketEvents.AUTH_EXPIRED}`,
      "disconnect true",
    ])
  })
})
