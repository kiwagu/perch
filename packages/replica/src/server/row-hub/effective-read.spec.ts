import { describe, expect, it } from 'vitest'

import { CONTRACT_ROLES, defineAbilityFor } from '@workspace/kernel'

import { memoSchema } from '../../__fixtures__/row-memo'

import { effectiveRead } from './effective-read'
import { formOf } from './forms'
import { visibleDiff } from './visible-diff'

const rules = memoSchema['memo'] ?? expect.unreachable('the memo table')
const ann = { id: 'idn_ann', role: CONTRACT_ROLES.member }
const admin = { id: 'idn_adm', role: CONTRACT_ROLES.admin }
const annsMemo = { author: 'member:idn_ann', body: 'mine' }
const bobsMemo = { author: 'member:idn_bob', body: 'his' }

describe('effectiveRead', () => {
  it('lets a member read what its level reads, and nothing withdrawn', () => {
    expect(effectiveRead(ann, rules, bobsMemo, false)).toBe(true)
    expect(effectiveRead(ann, rules, bobsMemo, true)).toBe(false)
    expect(effectiveRead(ann, undefined, bobsMemo, false)).toBe(false)
  })
})

describe('formOf', () => {
  it('gives the writer form to a member who may update the row, the plain form to any other', () => {
    const anns = defineAbilityFor(ann, memoSchema)
    const admins = defineAbilityFor(admin, memoSchema)

    expect(formOf(anns, 'memo', annsMemo)).toBe('writer')
    expect(formOf(anns, 'memo', bobsMemo)).toBe('plain')
    expect(formOf(admins, 'memo', bobsMemo)).toBe('writer')
  })
})

describe('visibleDiff', () => {
  it('sorts what a device holds against what it may hold: unchanged, form changes, upserts, removals', () => {
    const held = new Map([
      ['a', { version: 2, form: 'writer' as const }],
      ['b', { version: 1, form: 'plain' as const }],
      ['c', { version: 4, form: 'writer' as const }],
      ['gone', { version: 1, form: 'plain' as const }],
    ])
    const visible = new Map([
      ['a', { version: 2, form: 'writer' as const }],
      ['b', { version: 3, form: 'plain' as const }],
      ['c', { version: 4, form: 'plain' as const }],
      ['new', { version: 1, form: 'plain' as const }],
    ])

    expect(visibleDiff(held, visible)).toEqual({
      unchanged: ['a'],
      formChanges: ['c'],
      upserts: ['b', 'new'],
      removals: ['gone'],
    })
  })
})
