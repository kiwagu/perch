import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { CLOSE } from '@workspace/replica/protocol'
import { encodeRowMessage, rowClientMessage } from '@workspace/replica/rows'

import memoCreateFailsStatement from '../__fixtures__/memo-create-fails.surql'
import memosOfStatement from '../__fixtures__/memos-of.surql'
import { answerTo, creates, openRowStand, subscribed, upsertsOf } from '../__fixtures__/row-stand'

/**
 * The rows a served gateway carries on its sync socket, over a tenant schema with the fixture
 * table `memo`, which goes by rows: a welcomed device subscribes to an organisation's rows and
 * sends commands, and the row hub answers it in the organisation's turn of memberships.
 */

let stand: Awaited<ReturnType<typeof openRowStand>>
let base: typeof stand.base
let connect: typeof stand.connect

beforeEach(async () => {
  stand = await openRowStand()
  base = stand.base
  connect = stand.connect
})

afterEach(async () => {
  await stand.close()
})

describe('the sync socket carries rows', () => {
  it("takes a subscribe and a command end to end: the writer acked, every member's device given the row", async () => {
    await base.founded()
    await base.invited()

    const ann = await connect(base.ann)
    const bob = await connect(base.bob)

    await subscribed(ann.device, ann.acme)
    await subscribed(bob.device, bob.acme)

    const create = await creates(base.ann.identity.id, ann.acme, 'hello')

    ann.device.sendRow(create)

    expect(await ann.device.until(() => answerTo(ann.device.rows, 'cmd-1'))).toMatchObject({
      type: 'row-ack',
      outcome: 'written',
    })
    const [upsert, ...more] = upsertsOf(ann.device.rows)

    expect(more).toEqual([])
    expect(upsert).toMatchObject({ id: create.id, form: 'writer' })
    expect(upsert?.values['body']).toBe('hello')

    const received = await bob.device.until(() =>
      upsertsOf(bob.device.rows).find(({ id }) => id === create.id),
    )

    expect(received.form).toBe('plain')
    expect(received.values['body']).toBe('hello')
  })

  it('carries an answer of 8 MB in many frames, whole, the socket staying open', async () => {
    await base.founded()

    const handle = (await base.root.databases.acquire('acme'))._unsafeUnwrap()

    await handle.local.db.query(memosOfStatement, { count: 4000, author: base.ann.identity.id })
    handle.release()

    const ann = await connect(base.ann)

    await subscribed(ann.device, ann.acme)

    expect(upsertsOf(ann.device.rows)).toHaveLength(4000)
    expect(ann.device.rows.filter(({ type }) => type === 'rows').length).toBeGreaterThan(8)
  })

  it('refuses a subscribe naming acme by the generation of an organisation that went whole, once another took its key', async () => {
    await base.founded()

    const ann = await connect(base.ann)

    ;(await base.root.organisations.leaveAll(base.ann.identity.id))._unsafeUnwrap()
    ;(
      await base.root.organisations.create({
        identity: base.cat.identity.id,
        key: 'acme',
        name: 'Acme again',
      })
    )._unsafeUnwrap()

    const cat = await connect(base.cat)
    const stale = ann.acme?.generation ?? expect.unreachable('a membership of acme')

    for (const { device } of [ann, cat]) {
      device.sendRow({
        type: 'rows-subscribe',
        region: 'tenant:acme',
        generation: stale,
        sub: 'stale',
        inventory: [],
      })

      expect(
        await device.until(() => device.rows.find((message) => message.type === 'row-refused')),
      ).toMatchObject({ sub: 'stale', reason: 'forbidden' })
    }
  })

  it('closes a socket whose first message is a row message, not hello', async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${stand.server.port}/sync`)
    const closed = new Promise<number>((resolve) => {
      socket.addEventListener('close', (event) => resolve(event.code))
    })

    await new Promise((resolve) => socket.addEventListener('open', resolve))
    socket.send(
      encodeRowMessage(rowClientMessage, {
        type: 'rows-subscribe',
        region: 'tenant:acme',
        generation: { at: '2026-12-09T10:00:00Z', id: 'mbr_ann' },
        sub: 'sub-1',
        inventory: [],
      }),
    )

    expect(await closed).toBe(CLOSE.protocol)
  })

  it("answers not-subscribed to a command off the connection's current complete subscription", async () => {
    await base.founded()

    const ann = await connect(base.ann)

    await subscribed(ann.device, ann.acme, 'sub-2')
    ann.device.sendRow(await creates(base.ann.identity.id, ann.acme, 'late', { sub: 'sub-1' }))

    expect(await ann.device.until(() => answerTo(ann.device.rows, 'cmd-1'))).toMatchObject({
      type: 'row-refused',
      reason: 'not-subscribed',
    })
  })

  it("closes the socket as a failed server when the database fails a command's write, answering nothing", async () => {
    await base.founded()

    const handle = (await base.root.databases.acquire('acme'))._unsafeUnwrap()

    await handle.local.db.query(memoCreateFailsStatement)
    handle.release()

    const ann = await connect(base.ann)

    await subscribed(ann.device, ann.acme)
    ann.device.sendRow(await creates(base.ann.identity.id, ann.acme, 'lost'))

    expect((await ann.device.closed).code).toBe(1011)
    expect(answerTo(ann.device.rows, 'cmd-1')).toBeUndefined()
  })

  it("refuses a removed member's command in the organisation's turn, its socket kept open", async () => {
    await base.founded()
    await base.invited()

    const bob = await connect(base.bob)

    await subscribed(bob.device, bob.acme)
    ;(
      await base.root.organisations.remove({
        actor: base.ann.identity.id,
        key: 'acme',
        identity: base.bob.identity.id,
      })
    )._unsafeUnwrap()
    await bob.device.until(() =>
      bob.device.regions.find(
        (message) => message.type === 'memberships' && message.memberships.length === 0,
      ),
    )
    bob.device.sendRow(await creates(base.bob.identity.id, bob.acme, 'after'))

    expect(await bob.device.until(() => answerTo(bob.device.rows, 'cmd-1'))).toMatchObject({
      type: 'row-refused',
      reason: 'forbidden',
    })
    expect(bob.device.regions.some((message) => message.type === 'error')).toBe(false)
  })
})
