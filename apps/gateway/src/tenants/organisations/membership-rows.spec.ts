import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CONTRACT_ROLES } from '@workspace/kernel'

import memosOfStatement from '../../sync/__fixtures__/memos-of.surql'
import {
  answerTo,
  creates,
  openRowStand,
  subscribed,
  upsertsOf,
} from '../../sync/__fixtures__/row-stand'

/**
 * The membership paths keep the row hub in step: in the organisation's turn each change fences
 * the member's row subscriptions, writes, then brings them to what the directory committed, and
 * the member's listeners hear it only after that turn.
 */

let stand: Awaited<ReturnType<typeof openRowStand>>
let base: typeof stand.base

beforeEach(async () => {
  stand = await openRowStand()
  base = stand.base
})

afterEach(async () => {
  await stand.close()
})

/** Writes `count` memos of `author` into organisation `key`'s database, `mmo_0` onwards, at version 1. */
async function memosIn(key: string, author: string, count = 1): Promise<void> {
  const handle = (await base.root.databases.acquire(key))._unsafeUnwrap()

  await handle.local.db.query(memosOfStatement, { count, author })
  handle.release()
}

/** Holds the telling of `identity`'s memberships until `release` is called; `telling` says it began. */
function holdTellingOf(identity: string) {
  const state = { telling: false }
  let release = (): void => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })

  base.root.organisations.onChange(async (told) => {
    if (told === identity) {
      state.telling = true
      await held
    }
  })

  return { state, release: () => release() }
}

/** How the directory's statements this spec fails begin. */
const READS = {
  member: '-- The membership identity $identity holds',
  members: '-- Every membership of organisation $tenant',
  list: '-- The organisations identity $identity belongs to',
} as const

/**
 * Fails the next `count` runs of the directory statement `read` names, as a directory gone for a
 * moment does, until the reads fail or the answered `restore` runs. The driver's method is
 * shadowed on its instance: a vitest spy would wait on the lazy query it returns, so the query
 * would run twice.
 */
function failNextReads(read: keyof typeof READS, count = 1): () => void {
  const { db } = base.root.local
  const query = db.query
  const own = Object.getOwnPropertyDescriptor(db, 'query')
  let left = count
  const restore = () => {
    left = 0

    if (own === undefined) {
      Reflect.deleteProperty(db, 'query')
    } else {
      Reflect.defineProperty(db, 'query', own)
    }
  }
  const failing = (...args: unknown[]): unknown => {
    if (left > 0 && typeof args[0] === 'string' && args[0].startsWith(READS[read])) {
      left -= 1

      if (left === 0) {
        restore()
      }

      return Promise.reject(new Error('the directory is down'))
    }

    return Reflect.apply(query, db, args)
  }

  Reflect.defineProperty(db, 'query', { value: failing, configurable: true, writable: true })

  return restore
}

describe('the membership paths and the row hub', () => {
  it("ends a demoted admin's subscription with one not-subscribed frame; subscribed again, its rows come plain", async () => {
    await base.founded()
    await base.invited()
    ;(
      await base.root.organisations.setRole({
        actor: base.ann.identity.id,
        key: 'acme',
        identity: base.bob.identity.id,
        role: CONTRACT_ROLES.admin,
      })
    )._unsafeUnwrap()
    await memosIn('acme', base.ann.identity.id)

    const bob = await stand.connect(base.bob)

    await subscribed(bob.device, bob.acme)
    expect(upsertsOf(bob.device.rows)).toEqual([
      expect.objectContaining({ id: 'mmo_0', form: 'writer' }),
    ])
    ;(
      await base.root.organisations.setRole({
        actor: base.ann.identity.id,
        key: 'acme',
        identity: base.bob.identity.id,
        role: CONTRACT_ROLES.member,
      })
    )._unsafeUnwrap()

    const ended = await bob.device.until(() =>
      bob.device.rows.find((message) => message.type === 'row-refused'),
    )

    expect(ended).toEqual(expect.objectContaining({ sub: 'sub-1', reason: 'not-subscribed' }))
    expect(ended).not.toHaveProperty('cid')

    const answered = bob.device.rows.length

    bob.device.sendRow({
      type: 'rows-subscribe',
      region: 'tenant:acme',
      generation: bob.acme?.generation ?? expect.unreachable('a membership of acme'),
      sub: 'sub-2',
      inventory: [{ table: 'memo', id: 'mmo_0', version: 1, form: 'writer' }],
    })
    await bob.device.until(() =>
      bob.device.rows.find(
        (message) => message.type === 'rows' && message.sub === 'sub-2' && message.complete,
      ),
    )

    expect(upsertsOf(bob.device.rows.slice(answered))).toEqual([
      expect.objectContaining({ id: 'mmo_0', form: 'plain' }),
    ])
  })

  it("ends a demoted admin's subscription though the membership read after the change failed: subscribed again, its rows come plain, the next write reaches it and its own is acknowledged", async () => {
    await base.founded()
    await base.invited()
    ;(
      await base.root.organisations.setRole({
        actor: base.ann.identity.id,
        key: 'acme',
        identity: base.bob.identity.id,
        role: CONTRACT_ROLES.admin,
      })
    )._unsafeUnwrap()
    await memosIn('acme', base.ann.identity.id)

    const ann = await stand.connect(base.ann)
    const bob = await stand.connect(base.bob)

    await subscribed(ann.device, ann.acme)
    await subscribed(bob.device, bob.acme)

    failNextReads('member')

    // The change committed: the failed read of the row hub does not fail it.
    const changed = await base.root.organisations.setRole({
      actor: base.ann.identity.id,
      key: 'acme',
      identity: base.bob.identity.id,
      role: CONTRACT_ROLES.member,
    })

    expect(changed.isOk()).toBe(true)

    const ended = await bob.device.until(() =>
      bob.device.rows.find((message) => message.type === 'row-refused'),
    )

    expect(ended).toEqual(expect.objectContaining({ sub: 'sub-1', reason: 'not-subscribed' }))

    const answered = bob.device.rows.length

    bob.device.sendRow({
      type: 'rows-subscribe',
      region: 'tenant:acme',
      generation: bob.acme?.generation ?? expect.unreachable('a membership of acme'),
      sub: 'sub-2',
      inventory: [{ table: 'memo', id: 'mmo_0', version: 1, form: 'writer' }],
    })
    await bob.device.until(() =>
      bob.device.rows.find(
        (message) => message.type === 'rows' && message.sub === 'sub-2' && message.complete,
      ),
    )

    expect(upsertsOf(bob.device.rows.slice(answered))).toEqual([
      expect.objectContaining({ id: 'mmo_0', form: 'plain' }),
    ])

    const next = await creates(base.ann.identity.id, ann.acme, 'after the change')

    ann.device.sendRow(next)

    expect(
      await bob.device.until(() =>
        upsertsOf(bob.device.rows.slice(answered)).find(({ id }) => id === next.id),
      ),
    ).toEqual(expect.objectContaining({ form: 'plain' }))

    bob.device.sendRow(
      await creates(base.bob.identity.id, bob.acme, 'mine', {
        sub: 'sub-2',
        cid: 'cmd-bob',
        peer: '8',
      }),
    )

    expect(await bob.device.until(() => answerTo(bob.device.rows, 'cmd-bob'))).toMatchObject({
      type: 'row-ack',
    })
  })

  it.each([
    ['the catch-up of another subscription', 'members', 1],
    // The first read after the commit tells the identity's devices, and is told again later.
    ['the list of its memberships', 'list', 2],
  ] as const)(
    "answers an acceptance whose read of %s failed after its commit with its join: the invitation is spent, and the new member reads the organisation's rows",
    async (_, read, count) => {
      await base.founded()
      await memosIn('acme', base.ann.identity.id)

      const ann = await stand.connect(base.ann)

      await subscribed(ann.device, ann.acme)

      const invitation = (
        await base.root.organisations.invitations.invite({
          actor: base.ann.identity.id,
          key: 'acme',
          email: base.cat.identity.email,
          role: CONTRACT_ROLES.member,
        })
      )._unsafeUnwrap()
      const accept = () =>
        base.root.organisations.invitations.accept({
          identity: base.cat.identity.id,
          invitation: invitation.id,
        })

      const restore = failNextReads(read, count)
      const accepted = await accept()

      restore()
      expect(accepted._unsafeUnwrap()).toMatchObject({
        membership: { tenant: { key: 'acme' }, role: CONTRACT_ROLES.member },
      })
      expect((await accept())._unsafeUnwrapErr()).toEqual({
        kind: 'refused',
        code: 'invitation-gone',
      })

      const cat = await stand.connect(base.cat)

      await subscribed(cat.device, cat.acme)

      expect(upsertsOf(cat.device.rows)).toEqual([expect.objectContaining({ id: 'mmo_0' })])
    },
  )

  it.each([
    [
      'a removal',
      () =>
        base.root.organisations.remove({
          actor: base.ann.identity.id,
          key: 'acme',
          identity: base.bob.identity.id,
        }),
    ],
    [
      'a role change',
      () =>
        base.root.organisations.setRole({
          actor: base.ann.identity.id,
          key: 'acme',
          identity: base.bob.identity.id,
          role: CONTRACT_ROLES.admin,
        }),
    ],
  ])(
    "tells %s after the organisation's turn: a row step there is answered while the telling waits",
    async (_, change) => {
      await base.founded()
      await base.invited()

      const ann = await stand.connect(base.ann)

      await subscribed(ann.device, ann.acme)

      const hold = holdTellingOf(base.bob.identity.id)
      const changed = change()

      await vi.waitFor(() => expect(hold.state.telling).toBe(true))
      ann.device.sendRow(await creates(base.ann.identity.id, ann.acme, 'meanwhile'))

      expect(await ann.device.until(() => answerTo(ann.device.rows, 'cmd-1'))).toMatchObject({
        type: 'row-ack',
      })

      hold.release()
      expect((await changed).isOk()).toBe(true)
    },
  )

  it("tells an acceptance after the organisation's turn: a row step there is answered while the telling waits", async () => {
    await base.founded()

    const ann = await stand.connect(base.ann)

    await subscribed(ann.device, ann.acme)

    const invitation = (
      await base.root.organisations.invitations.invite({
        actor: base.ann.identity.id,
        key: 'acme',
        email: base.cat.identity.email,
        role: CONTRACT_ROLES.member,
      })
    )._unsafeUnwrap()
    const hold = holdTellingOf(base.cat.identity.id)
    const accepted = base.root.organisations.invitations.accept({
      identity: base.cat.identity.id,
      invitation: invitation.id,
    })

    await vi.waitFor(() => expect(hold.state.telling).toBe(true))
    ann.device.sendRow(await creates(base.ann.identity.id, ann.acme, 'meanwhile'))

    expect(await ann.device.until(() => answerTo(ann.device.rows, 'cmd-1'))).toMatchObject({
      type: 'row-ack',
    })

    hold.release()
    expect((await accepted).isOk()).toBe(true)
  })

  it("ends a departing identity's subscriptions without a frame, and retires an organisation that went whole", async () => {
    await base.founded()
    await base.invited()
    ;(
      await base.root.organisations.create({
        identity: base.bob.identity.id,
        key: 'solo',
        name: 'Solo',
      })
    )._unsafeUnwrap()
    await memosIn('acme', base.ann.identity.id)
    await memosIn('solo', base.bob.identity.id)

    const bob = await stand.connect(base.bob)

    await subscribed(bob.device, bob.of('acme'), 'in-acme')
    await subscribed(bob.device, bob.of('solo'), 'in-solo')

    const before = bob.device.rows.length
    const fenced = vi.spyOn(base.root.rows, 'fenceMember')
    const reconciled = vi.spyOn(base.root.rows, 'reconcileMember')
    const retired = vi.spyOn(base.root.rows, 'retireTenant')

    expect((await base.root.organisations.leaveAll(base.bob.identity.id)).isOk()).toBe(true)
    expect(fenced.mock.calls).toEqual([['tenant:acme', base.bob.identity.id]])
    expect(reconciled.mock.calls.map(([, region, identity]) => [region, identity])).toEqual([
      ['tenant:acme', base.bob.identity.id],
    ])
    expect(retired.mock.calls).toEqual([['tenant:solo']])

    // Acme goes on, and a new organisation takes the key `solo`: each gets a row written.
    const ann = await stand.connect(base.ann)

    await subscribed(ann.device, ann.acme)
    ann.device.sendRow(await creates(base.ann.identity.id, ann.acme, 'after'))
    ;(
      await base.root.organisations.create({
        identity: base.cat.identity.id,
        key: 'solo',
        name: 'Solo again',
      })
    )._unsafeUnwrap()

    const cat = await stand.connect(base.cat)

    await subscribed(cat.device, cat.of('solo'))
    cat.device.sendRow(await creates(base.cat.identity.id, cat.of('solo'), 'again'))

    for (const writer of [ann, cat]) {
      expect(await writer.device.until(() => answerTo(writer.device.rows, 'cmd-1'))).toMatchObject({
        type: 'row-ack',
      })
    }

    // Bob's socket answers in order: once its probe's heads came back, any frame sent it before has.
    bob.device.send({ type: 'probe', regions: [] })
    await bob.device.until(() => bob.device.regions.find((message) => message.type === 'heads'))

    expect(bob.device.rows.slice(before)).toEqual([])
  })
})
