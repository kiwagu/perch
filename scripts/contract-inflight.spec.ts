import { describe, expect, it } from 'bun:test'

import { AREA_KINDS } from '@workspace/ui-contract'

import { KINDS } from './branch-name/index.ts'

describe('contract:inflight, the branches it checks', () => {
  it('knows every kind of work an area branch may be named by, and no other', () => {
    expect([...AREA_KINDS].sort()).toEqual([...KINDS].sort())
  })
})
