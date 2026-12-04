import { describe, expect, it } from 'vitest'

import { jobIdFactory } from '@workspace/ids'
import { z } from '@workspace/zod'

import type { JobKind } from './job'
import { jobDraft } from './job-draft.rule'
import { jobIdFromKey } from './job-id.rule'

const sample: JobKind<{ readonly to: string }> = {
  name: 'sample.send',
  payload: z.object({ to: z.string().min(1) }),
}

const RUN_AT = new Date('2026-12-04T10:00:00Z')

describe('jobDraft', () => {
  it('derives the id from the key when one is given', () => {
    const draft = jobDraft(sample, { to: 'a' }, { runAt: RUN_AT, key: 'sample:a' })._unsafeUnwrap()

    expect(draft).toEqual({
      id: jobIdFromKey('sample:a'),
      kind: 'sample.send',
      payload: { to: 'a' },
      runAt: RUN_AT,
      key: 'sample:a',
    })
  })

  it('mints a random id without a key', () => {
    const first = jobDraft(sample, { to: 'a' }, { runAt: RUN_AT })._unsafeUnwrap()
    const second = jobDraft(sample, { to: 'a' }, { runAt: RUN_AT })._unsafeUnwrap()

    expect(jobIdFactory.is(first.id)).toBe(true)
    expect(first.id).not.toBe(second.id)
    expect(first).not.toHaveProperty('key')
  })

  it('refuses a payload its kind refuses, naming the kind and no value of the payload', () => {
    const refused = jobDraft(sample, { to: '' }, { runAt: RUN_AT })._unsafeUnwrapErr()

    expect(refused).toEqual({ code: 'jobs:PAYLOAD_INVALID', kind: 'sample.send' })
  })
})
