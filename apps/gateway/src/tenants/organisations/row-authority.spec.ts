import { okAsync, ResultAsync } from 'neverthrow'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { CONTRACT_ROLES } from '@workspace/kernel'
import type { TenantTurn } from '@workspace/replica/server'

import { closeHarness, harness } from '../__fixtures__/organisation-routes'

import { MembershipRowAuthority } from './row-authority'
import { MembershipTurns } from './turns'

type Base = Awaited<ReturnType<typeof harness>>

let base: Base
let turns: MembershipTurns
let authority: MembershipRowAuthority

beforeEach(async () => {
  base = await harness()
  turns = new MembershipTurns()
  authority = new MembershipRowAuthority({ directory: base.root.local, turns })
})

afterEach(async () => {
  await closeHarness()
})

/** What a step read in the turn `key` gives it: the tenant, and the memberships asked for. */
function readIn(key: string, identity: string) {
  return authority.inTurn(key, (turn: TenantTurn) =>
    turn
      .member(identity)
      .andThen((member) =>
        turn.members().map((members) => ({ tenantId: turn.tenantId, member, members })),
      ),
  )
}

describe('MembershipRowAuthority', () => {
  it('reads, in the turn of the ready organisation a key names, each membership with its role and generation', async () => {
    const ann = await base.founded()
    const bob = await base.invited()

    const read = (await readIn('acme', base.bob.identity.id))._unsafeUnwrap()

    expect(read.tenantId).toBe(ann.tenant.id)
    expect(read.member).toEqual({
      identity: base.bob.identity.id,
      role: CONTRACT_ROLES.member,
      generation: bob.generation,
    })
    expect(read.members).toHaveLength(2)
    expect(read.members).toEqual(
      expect.arrayContaining([
        { identity: base.ann.identity.id, role: CONTRACT_ROLES.admin, generation: ann.generation },
        { identity: base.bob.identity.id, role: CONTRACT_ROLES.member, generation: bob.generation },
      ]),
    )
    expect((await readIn('acme', base.cat.identity.id))._unsafeUnwrap().member).toBeUndefined()
  })

  it('gives a key that names no organisation a turn of nobody', async () => {
    expect((await readIn('nowhere', base.ann.identity.id))._unsafeUnwrap()).toEqual({
      tenantId: undefined,
      member: undefined,
      members: [],
    })
  })

  it("runs a step only once the change of memberships holding the organisation's turn settled", async () => {
    const ann = await base.founded()
    const order: string[] = []
    let release = (): void => {}
    const held = turns.ofTenants([ann.tenant.id], () => {
      order.push('change')

      return ResultAsync.fromSafePromise(new Promise<void>((resolve) => (release = resolve)))
    })
    const step = authority.inTurn('acme', () => {
      order.push('step')

      return okAsync(undefined)
    })

    // The directory answers in the order it was asked: once a later read came back, the step has
    // read its key and waits for the turn.
    expect((await base.root.organisations.membershipsOf(base.ann.identity.id)).isOk()).toBe(true)
    expect(order).toEqual(['change'])

    release()
    expect((await held).isOk()).toBe(true)
    expect((await step).isOk()).toBe(true)
    expect(order).toEqual(['change', 'step'])
  })

  it('gives a step a turn of nobody when, while it waited, its organisation went whole and another took the key', async () => {
    const ann = await base.founded()
    let release = (): void => {}
    const held = turns.ofTenants([ann.tenant.id], () =>
      ResultAsync.fromSafePromise(new Promise<void>((resolve) => (release = resolve))),
    )
    const read = readIn('acme', base.cat.identity.id)

    expect((await base.root.organisations.leaveAll(base.ann.identity.id)).isOk()).toBe(true)
    ;(
      await base.root.organisations.create({
        identity: base.cat.identity.id,
        key: 'acme',
        name: 'Acme again',
      })
    )._unsafeUnwrap()
    release()
    expect((await held).isOk()).toBe(true)

    expect((await read)._unsafeUnwrap()).toEqual({
      tenantId: undefined,
      member: undefined,
      members: [],
    })
  })
})
