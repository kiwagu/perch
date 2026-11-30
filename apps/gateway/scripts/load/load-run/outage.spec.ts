import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { outage, restartDeadlineMs } from './outage'

/** Stand-ins for the gateway's stop and start that write down when each happened. */
function gateways() {
  const events: string[] = []

  return {
    events,
    stop: async (): Promise<void> => {
      events.push(`stop@${Date.now()}`)
    },
    start: async (): Promise<string> => {
      events.push(`start@${Date.now()}`)

      return 'new gateway'
    },
  }
}

describe('outage', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the gateway down for the down time, then starts the new one', async () => {
    const { events, stop, start } = gateways()
    const started = outage({ stop, start }, 5_000)

    await vi.advanceTimersByTimeAsync(4_999)
    expect(events).toEqual(['stop@0'])

    await vi.advanceTimersByTimeAsync(1)
    expect(events).toEqual(['stop@0', 'start@5000'])
    await expect(started).resolves.toBe('new gateway')
  })

  it('starts the new gateway as soon as the old one has stopped when there is no down time', async () => {
    const { events, stop, start } = gateways()

    await expect(outage({ stop, start }, 0)).resolves.toBe('new gateway')
    expect(events).toEqual(['stop@0', 'start@0'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('counts the down time from the moment the old gateway has stopped', async () => {
    const events: string[] = []
    const started = outage(
      {
        stop: async () => {
          await new Promise((done) => setTimeout(done, 3_000))
          events.push(`stopped@${Date.now()}`)
        },
        start: async () => {
          events.push(`start@${Date.now()}`)
        },
      },
      5_000,
    )

    await vi.advanceTimersByTimeAsync(7_999)
    expect(events).toEqual(['stopped@3000'])

    await vi.advanceTimersByTimeAsync(1)
    await started
    expect(events).toEqual(['stopped@3000', 'start@8000'])
  })
})

describe('restartDeadlineMs', () => {
  it('gives the devices 120 s once the down time is over', () => {
    expect(restartDeadlineMs(0)).toBe(120_000)
    expect(restartDeadlineMs(20_000)).toBe(140_000)
  })
})
