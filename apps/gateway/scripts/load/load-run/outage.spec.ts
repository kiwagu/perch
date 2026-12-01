import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { outage, restartDeadline } from './outage'

/**
 * Stand-ins for the gateway's stop and start that write down when each happened: the old
 * gateway takes `exitMs` to exit, and the start writes the instant the down time ended too.
 */
function gateways(exitMs = 0) {
  const events: string[] = []

  return {
    events,
    stop: async (): Promise<void> => {
      if (exitMs > 0) await new Promise((done) => setTimeout(done, exitMs))
      events.push(`exited@${Date.now()}`)
    },
    start: async (heldUntil: number): Promise<string> => {
      events.push(`start@${Date.now()} held until ${heldUntil}`)

      return 'new gateway'
    },
  }
}

const clock = (): number => Date.now()

describe('outage', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the gateway down for the down time, then starts the new one', async () => {
    const { events, stop, start } = gateways()
    const started = outage({ stop, start }, 5_000, clock)

    await vi.advanceTimersByTimeAsync(4_999)
    expect(events).toEqual(['exited@0'])

    await vi.advanceTimersByTimeAsync(1)
    expect(events).toEqual(['exited@0', 'start@5000 held until 5000'])
    await expect(started).resolves.toBe('new gateway')
  })

  it('counts the down time from the moment the old gateway has exited', async () => {
    const { events, stop, start } = gateways(3_000)
    const started = outage({ stop, start }, 5_000, clock)

    await vi.advanceTimersByTimeAsync(7_999)
    expect(events).toEqual(['exited@3000'])

    await vi.advanceTimersByTimeAsync(1)
    await started
    expect(events).toEqual(['exited@3000', 'start@8000 held until 8000'])
  })

  it('starts the new gateway as soon as the old one has exited when there is no down time', async () => {
    const { events, stop, start } = gateways(3_000)
    const started = outage({ stop, start }, 0, clock)

    await vi.advanceTimersByTimeAsync(3_000)
    await expect(started).resolves.toBe('new gateway')
    expect(events).toEqual(['exited@3000', 'start@3000 held until 3000'])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('restartDeadline', () => {
  it('gives the devices 120 s from the end of the down time', () => {
    expect(restartDeadline({ stoppedAt: 1_000, heldUntil: 26_000, downMs: 20_000 })).toBe(146_000)
  })

  it('gives them 120 s from the stop when there is no down time, however long the exit took', () => {
    expect(restartDeadline({ stoppedAt: 1_000, heldUntil: 4_000, downMs: 0 })).toBe(121_000)
  })
})
