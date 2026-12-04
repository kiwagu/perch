import { describe, expect, it } from 'vitest'

import { jobIdFactory } from '@workspace/ids'

import { jobIdFromKey } from './job-id.rule'

/** The workspace id format at its full depth: prefix, 16 and 10 Crockford base32 characters. */
const FULL = /^job_[0-9abcdefghjkmnpqrstvwxyz]{16}\.[0-9abcdefghjkmnpqrstvwxyz]{10}$/

describe('jobIdFromKey', () => {
  it('derives the same id from the same key', () => {
    expect(jobIdFromKey('recurring:jobs.purge')).toBe(jobIdFromKey('recurring:jobs.purge'))
  })

  it('derives different ids from different keys', () => {
    expect(jobIdFromKey('recurring:jobs.purge')).not.toBe(jobIdFromKey('recurring:jobs.purgf'))
  })

  it('derives an id of the job kind in the full workspace format', () => {
    const id = jobIdFromKey('invited:inv_0000000000000000.01m52pexcp')

    expect(id).toMatch(FULL)
    expect(jobIdFactory.is(id)).toBe(true)
  })
})
