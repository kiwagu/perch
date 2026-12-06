import { createHash } from 'node:crypto'

import type { JobId } from '@workspace/ids'
import { jobIdFactory } from '@workspace/ids'

/** Crockford's base32, lower case: the alphabet of the workspace id format. */
const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'

/** The characters of an id after its prefix: 16, a dot, then 10. */
const LENGTH = 26

/**
 * The id of the job known by `key`: the workspace id format, its 26 characters taken five bits at a
 * time from the SHA-256 of the key. One key always gives one id, so a job inserted again under its
 * key is the same row, and two keys give two ids.
 */
export function jobIdFromKey(key: string): JobId {
  const digest = createHash('sha256').update(key).digest()
  const chars = Array.from({ length: LENGTH }, (_, index) => {
    const bit = index * 5
    const byte = bit >> 3
    const word = ((digest[byte] ?? 0) << 8) | (digest[byte + 1] ?? 0)

    return ALPHABET[(word >> (11 - (bit & 7))) & 31] ?? '0'
  })

  return jobIdFactory.assert(`job_${chars.slice(0, 16).join('')}.${chars.slice(16).join('')}`)
}
