/**
 * The served gateway over a tenant schema with the fixture table `memo`, which goes by rows, and
 * what its specs do with it: devices welcomed on the sync socket, their subscribes to an
 * organisation's rows, and their commands, built as a device's writer builds them.
 */

import { expect } from 'vitest'

import { readSchema } from '@workspace/data/schema-files'
import { replicaSchema } from '@workspace/database/replica-schema'
import { allocateBoundId } from '@workspace/ids'
import type { Membership } from '@workspace/replica/protocol'
import { type RowCommand, type RowServerMessage, toRowCommand } from '@workspace/replica/rows'
import { memoCommands, memoSchema, memoTable } from '@workspace/replica/testing'

import { startServer } from '../../server'
import { closeHarness, deviceOf, harness } from '../../tenants/__fixtures__/organisation-routes'

import { SocketDevice } from './socket-device'

type Base = Awaited<ReturnType<typeof harness>>

/** An account of the stand: its identity and its session's token. */
export type StandAccount = Base['ann']

/** Opens the gateway over `memo` and its server; `close` closes the devices, then both. */
export async function openRowStand() {
  const base = await harness({
    schema: {
      tenant: `${readSchema('tenant')}\n${memoTable}`,
      replica: { ...replicaSchema, memo: memoSchema['memo'] ?? expect.unreachable('memo') },
    },
  })
  const server = startServer(base.root, { port: 0, hostname: '127.0.0.1' })
  const opened: SocketDevice[] = []

  /** `who`'s device, welcomed; `of(key)` is its membership of that organisation the welcome named. */
  const connect = async (who: StandAccount) => {
    const { device, welcome } = await SocketDevice.open(server.port, {
      token: who.token,
      device: deviceOf(who.identity.email),
    })

    opened.push(device)

    const of = (key: string): Membership | undefined =>
      welcome.memberships.find(({ tenant }) => tenant.key === key)

    return { device, of, acme: of('acme') }
  }

  return {
    base,
    server,
    connect,
    close: async () => {
      for (const device of opened.splice(0)) {
        device.close()
      }

      await server.stop()
      await closeHarness()
    },
  }
}

/** The membership's generation; a spec that has none fails. */
const generationOf = (membership: Membership | undefined) =>
  membership?.generation ?? expect.unreachable('a membership')

/** Subscribes `device` to the rows of `membership`'s organisation under `sub`; answers once complete. */
export async function subscribed(
  device: SocketDevice,
  membership: Membership | undefined,
  sub = 'sub-1',
): Promise<RowServerMessage> {
  device.sendRow({
    type: 'rows-subscribe',
    region: `tenant:${membership?.tenant.key ?? 'acme'}`,
    generation: generationOf(membership),
    sub,
    inventory: [],
  })

  return device.until(() =>
    device.rows.find(
      (message) => message.type === 'rows' && message.sub === sub && message.complete,
    ),
  )
}

/**
 * A create of a memo by `identity` with `body` in `membership`'s organisation, under a fresh id
 * bound to it, as its device writes it under `peer` (one peer per identity: the gateway refuses a
 * peer another identity wrote with).
 */
export async function creates(
  identity: string,
  membership: Membership | undefined,
  body: string,
  { sub = 'sub-1', cid = 'cmd-1', peer = '7' } = {},
): Promise<RowCommand> {
  const { id, seed } = await allocateBoundId('mmo', identity)
  const entry = toRowCommand({
    command: memoCommands.create,
    params: { id, author: identity, body },
    meta: { seed },
    schema: memoSchema,
    local: { base: undefined, pending: [] },
    peers: { stamp: peer, documentOf: () => peer },
  })._unsafeUnwrap()

  return {
    type: 'row-command',
    region: `tenant:${membership?.tenant.key ?? 'acme'}`,
    generation: generationOf(membership),
    sub,
    ...entry,
    sets: [...entry.sets],
    documents: [...entry.documents],
    cid,
  }
}

/** The ack or the refusal of command `cid` among `rows`. */
export const answerTo = (rows: readonly RowServerMessage[], cid: string) =>
  rows.find(
    (message) =>
      (message.type === 'row-ack' || message.type === 'row-refused') && message.cid === cid,
  )

/** Every row the `rows` frames among `rows` upserted, in order. */
export const upsertsOf = (rows: readonly RowServerMessage[]) =>
  rows.flatMap((message) => (message.type === 'rows' ? message.upserts : []))
