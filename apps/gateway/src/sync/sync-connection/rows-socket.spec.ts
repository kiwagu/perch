import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { readSchema } from '@workspace/data/schema-files'
import { replicaSchema } from '@workspace/database/replica-schema'
import { allocateBoundId } from '@workspace/ids'
import { CLOSE, type Membership } from '@workspace/replica/protocol'
import {
  encodeRowMessage,
  type RowCommand,
  type RowServerMessage,
  rowClientMessage,
  toRowCommand,
} from '@workspace/replica/rows'
import { memoCommands, memoSchema, memoTable } from '@workspace/replica/testing'

import { type RunningServer, startServer } from '../../server'
import { closeHarness, deviceOf, harness } from '../../tenants/__fixtures__/organisation-routes'
import memoCreateFailsStatement from '../__fixtures__/memo-create-fails.surql'
import memosOfStatement from '../__fixtures__/memos-of.surql'
import { SocketDevice } from '../__fixtures__/socket-device'

/**
 * The rows a served gateway carries on its sync socket, over a tenant schema with the fixture
 * table `memo`, which goes by rows: a welcomed device subscribes to an organisation's rows and
 * sends commands, and the row hub answers it in the organisation's turn of memberships.
 */

type Base = Awaited<ReturnType<typeof harness>>

let base: Base
let server: RunningServer
const opened: SocketDevice[] = []

beforeEach(async () => {
  base = await harness({
    schema: {
      tenant: `${readSchema('tenant')}\n${memoTable}`,
      replica: { ...replicaSchema, memo: memoSchema['memo'] ?? expect.unreachable('memo') },
    },
  })

  server = startServer(base.root, { port: 0, hostname: '127.0.0.1' })
})

afterEach(async () => {
  for (const device of opened.splice(0)) {
    device.close()
  }

  await server.stop()
  await closeHarness()
})

/** `who`'s device, welcomed; its membership of acme as the welcome names it, if any. */
async function connect(who: Base['ann']) {
  const { device, welcome } = await SocketDevice.open(server.port, {
    token: who.token,
    device: deviceOf(who.identity.email),
  })

  opened.push(device)

  return {
    device,
    acme: welcome.memberships.find(({ tenant }) => tenant.key === 'acme'),
  }
}

/** Subscribes `device` to acme's rows as `membership` under `sub`; answers once complete. */
async function subscribed(device: SocketDevice, membership: Membership | undefined, sub = 'sub-1') {
  const generation = membership?.generation ?? expect.unreachable('a membership of acme')

  device.sendRow({ type: 'rows-subscribe', region: 'tenant:acme', generation, sub, inventory: [] })

  return device.until(() =>
    device.rows.find(
      (message) => message.type === 'rows' && message.sub === sub && message.complete,
    ),
  )
}

/** A create of a memo by `identity` with `body`, under a fresh id bound to it, as its device writes it. */
async function creates(
  identity: string,
  membership: Membership | undefined,
  body: string,
  { sub = 'sub-1', cid = 'cmd-1' } = {},
): Promise<RowCommand> {
  const { id, seed } = await allocateBoundId('mmo', identity)
  const entry = toRowCommand({
    command: memoCommands.create,
    params: { id, author: identity, body },
    meta: { seed },
    schema: memoSchema,
    local: { base: undefined, pending: [] },
    peers: { stamp: '7', documentOf: () => '7' },
  })._unsafeUnwrap()

  return {
    type: 'row-command',
    region: 'tenant:acme',
    generation: membership?.generation ?? expect.unreachable('a membership of acme'),
    sub,
    ...entry,
    sets: [...entry.sets],
    documents: [...entry.documents],
    cid,
  }
}

const answerTo = (rows: readonly RowServerMessage[], cid: string) =>
  rows.find(
    (message) =>
      (message.type === 'row-ack' || message.type === 'row-refused') && message.cid === cid,
  )

const upsertsOf = (rows: readonly RowServerMessage[]) =>
  rows.flatMap((message) => (message.type === 'rows' ? message.upserts : []))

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
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/sync`)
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
