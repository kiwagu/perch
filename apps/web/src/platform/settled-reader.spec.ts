import { describe, expect, it } from 'vitest'

import { GUEST } from '@workspace/ui-contract/anchors'

import { holding } from './__fixtures__/router'
import { readerOf } from './settled-reader'

/** The account `holding` signs in. */
const ANN = 'idn_0000000000000000.01m52pexcp'

describe('readerOf', () => {
  it('gives no reader without a session or while nobody is signed in', () => {
    expect(readerOf(undefined)).toBeUndefined()
    expect(readerOf(holding([GUEST]))).toBeUndefined()
  })

  it('gives a member of no organisation its id, identity and platform roles, and no organisation role', () => {
    expect(readerOf(holding(['identity', 'operator']))).toEqual({
      id: ANN,
      roles: ['identity', 'operator'],
      organisationRoles: [],
    })
  })

  it('gives a member its role in the current organisation both as a role and as its organisation role', () => {
    const reader = readerOf(holding(['identity', 'admin']))

    expect(reader?.id).toBe(ANN)
    expect([...(reader?.roles ?? [])].sort()).toEqual(['admin', 'identity'])
    expect(reader?.organisationRoles).toEqual(['admin'])
  })
})
