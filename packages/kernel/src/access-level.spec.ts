import { describe, expect, it } from 'vitest'

import type { Member, TenantRole } from './ability'
import { type AccessRules, atLeast, type Level, levelOf, VISIBILITIES } from './access-level'
import { CONTRACT_ROLES } from './contract-terms.gen'

const ann: Member = { id: 'idn_ann', role: CONTRACT_ROLES.member }
const bob: Member = { id: 'idn_bob', role: CONTRACT_ROLES.admin }

/** A note-like table: its author owns it, admins and members read it. */
const rules: AccessRules = {
  owner: 'author',
  read: { roles: [CONTRACT_ROLES.admin, CONTRACT_ROLES.member] },
}

const annsRow = { author: 'member:idn_ann', visibility: 'private' }

describe('levelOf', () => {
  it('gives the owner of a record manage, whether the owner field names a key or a member record', () => {
    expect(levelOf(ann, rules, annsRow)).toBe('manage')
    expect(levelOf(ann, rules, { author: 'idn_ann' })).toBe('manage')
  })

  it('gives read to a member whose role the read rule lists', () => {
    expect(levelOf(bob, rules, annsRow)).toBe('read')
    expect(
      levelOf(bob, { owner: 'author', read: { roles: [CONTRACT_ROLES.admin] } }, annsRow),
    ).toBe('read')
  })

  it('gives read when the record says the organisation may see it through the visibility field', () => {
    const visible: AccessRules = { owner: 'author', read: { roles: [], visibleBy: 'visibility' } }

    expect(levelOf(bob, visible, { author: 'member:idn_ann', visibility: 'organisation' })).toBe(
      'read',
    )
    expect(levelOf(bob, visible, annsRow)).toBe('none')
  })

  it('gives none with no source, with no rules, and with no record for an owner or visibility source', () => {
    const adminsOnly: AccessRules = { owner: 'author', read: { roles: [CONTRACT_ROLES.admin] } }

    expect(levelOf(ann, adminsOnly, { author: 'member:idn_bob' })).toBe('none')
    expect(levelOf(ann, undefined, annsRow)).toBe('none')
    expect(levelOf(ann, { owner: 'author' }, undefined)).toBe('none')
    expect(levelOf(bob, { read: { roles: [], visibleBy: 'visibility' } })).toBe('none')
  })

  it('takes the highest level of the sources that hold: an owner whose role is listed manages', () => {
    expect(levelOf(ann, rules, annsRow)).toBe('manage')
    expect(
      levelOf(
        ann,
        { ...rules, read: { roles: [CONTRACT_ROLES.member], visibleBy: 'visibility' } },
        {
          author: 'member:idn_ann',
          visibility: 'organisation',
        },
      ),
    ).toBe('manage')
  })

  it('never lowers a level when a source is added to a rule set', () => {
    const roleSets: ReadonlyArray<readonly TenantRole[]> = [
      [],
      [CONTRACT_ROLES.member],
      [CONTRACT_ROLES.admin],
      [CONTRACT_ROLES.admin, CONTRACT_ROLES.member],
    ]
    const ruleSets: AccessRules[] = []

    for (const owner of [undefined, 'author']) {
      for (const roles of roleSets) {
        for (const visibleBy of [undefined, 'visibility']) {
          ruleSets.push({
            ...(owner === undefined ? {} : { owner }),
            read: { roles, ...(visibleBy === undefined ? {} : { visibleBy }) },
          })
        }
      }
    }

    const added: ReadonlyArray<(rule: AccessRules) => AccessRules> = [
      (rule) => ({ ...rule, owner: 'author' }),
      (rule) => ({
        ...rule,
        read: { ...rule.read, roles: [...(rule.read?.roles ?? []), CONTRACT_ROLES.member] },
      }),
      (rule) => ({ ...rule, read: { roles: rule.read?.roles ?? [], visibleBy: 'visibility' } }),
    ]
    const records = [
      annsRow,
      { author: 'member:idn_bob', visibility: 'organisation' },
      { author: 'member:idn_bob', visibility: 'private' },
      undefined,
    ]
    const order: readonly Level[] = ['none', 'read', 'manage']
    let checked = 0

    for (const rule of ruleSets) {
      for (const add of added) {
        for (const member of [ann, bob]) {
          for (const record of records) {
            const before = levelOf(member, rule, record)
            const after = levelOf(member, add(rule), record)

            expect(order.indexOf(after)).toBeGreaterThanOrEqual(order.indexOf(before))
            checked += 1
          }
        }
      }
    }

    expect(checked).toBe(ruleSets.length * added.length * 2 * records.length)
  })
})

describe('atLeast', () => {
  it('orders the levels none, read, manage', () => {
    expect(atLeast('manage', 'read')).toBe(true)
    expect(atLeast('read', 'read')).toBe(true)
    expect(atLeast('read', 'manage')).toBe(false)
    expect(atLeast('none', 'read')).toBe(false)
  })
})

describe('VISIBILITIES', () => {
  it('names private first, the default, then organisation', () => {
    expect(VISIBILITIES).toEqual(['private', 'organisation'])
  })
})
