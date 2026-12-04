import { okAsync } from 'neverthrow'
import { describe, expect, it } from 'vitest'

import { jobIdFactory } from '@workspace/ids'
import { z } from '@workspace/zod'

import type { JobHandler } from './job-handler'
import { JobHandlers } from './job-handlers'
import { JobKindTakenException } from './job-kind-taken.exception'

const context = {
  signal: new AbortController().signal,
  job: { id: jobIdFactory.create(), failures: 0, expiries: 0 },
}

/** A handler of `name` that answers done and records the payloads it ran with. */
function recording(name: string, seen: unknown[] = []): JobHandler<{ readonly n: number }> {
  return {
    kind: { name, payload: z.object({ n: z.number().int() }) },
    run: (payload) => {
      seen.push(payload)

      return okAsync({})
    },
  }
}

describe('JobHandlers', () => {
  it('lists every kind added', () => {
    const handlers = new JobHandlers().add(recording('a.one')).add(recording('a.two'))

    expect(handlers.kinds()).toEqual(['a.one', 'a.two'])
  })

  it('refuses a second handler of a kind', () => {
    const handlers = new JobHandlers().add(recording('a.one'))

    expect(() => handlers.add(recording('a.one'))).toThrow(JobKindTakenException)
  })

  it('answers a payload the kind refuses with a terminal jobs:PAYLOAD_INVALID, not running it', async () => {
    const seen: unknown[] = []
    const handler = new JobHandlers().add(recording('a.one', seen)).get('a.one')
    const outcome = await handler?.run({ n: 'one' }, context)

    expect(outcome?._unsafeUnwrapErr()).toEqual({ code: 'jobs:PAYLOAD_INVALID', terminal: true })
    expect(seen).toEqual([])
  })

  it('runs the handler with the parsed payload', async () => {
    const seen: unknown[] = []
    const handler = new JobHandlers().add(recording('a.one', seen)).get('a.one')
    const outcome = await handler?.run({ n: 2 }, context)

    expect(outcome?.isOk()).toBe(true)
    expect(seen).toEqual([{ n: 2 }])
  })

  it('knows no handler for a kind not added', () => {
    expect(new JobHandlers().get('a.one')).toBeUndefined()
  })

  it('lists the recurring kinds with their schedule and token fields', () => {
    const schedule = { everyMs: 86_400_000, offsetMs: 10_800_000 }
    const handlers = new JobHandlers()
      .add(recording('a.one'))
      .add({ ...recording('a.daily'), recurring: schedule, tokens: ['n'] })

    expect(handlers.recurring().map((handler) => handler.kind)).toEqual(['a.daily'])
    expect(handlers.get('a.daily')).toMatchObject({ recurring: schedule, tokens: ['n'] })
    expect(handlers.get('a.one')?.tokens).toEqual([])
  })
})
