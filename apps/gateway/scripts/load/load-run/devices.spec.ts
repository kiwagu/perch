import { afterEach, describe, expect, it, vi } from 'vitest'

import { CONTRACT_ROLES } from '@workspace/kernel'
import { Mailbox } from '@workspace/mailbox'
import { RegionDoc } from '@workspace/replica'
import {
  clientMessage,
  decodeMessage,
  encodeMessage,
  type ServerMessage,
  serverMessage,
} from '@workspace/replica/protocol'
import {
  decodeRowMessage,
  encodeRowMessage,
  type RowClientMessage,
  type RowServerMessage,
  type RowUpsert,
  rowClientMessage,
  rowServerMessage,
} from '@workspace/replica/rows'

import { LatencyBook, parseArgs } from '../metrics'

import { openSim, write } from './devices'
import type { Run } from './state'
import { subscribeRows } from './subscribe-rows'

const region = 'tenant:acme'
const generation = { at: '2026-12-09T10:00:00.000Z', id: 'mbr_1' }

/** What the gateway does with a device's subscription to the rows. */
type RowsAnswer = 'complete' | 'never' | 'close'

/** A note the gateway's first answer to a rows subscribe carries. */
const held: RowUpsert = {
  table: 'note',
  id: 'nte_a',
  version: 1,
  form: 'plain',
  values: { text: 'held' },
}

/**
 * A gateway that welcomes each hello as a member of acme, answers a region subscribe with an
 * empty snapshot and a rows subscribe as `answer` says, its first `complete` carrying `held`. It
 * keeps the rows subscribes it took, the hellos it counted, and a way to send to the last socket.
 */
function gateway(answer: RowsAnswer) {
  const subscribes: Extract<RowClientMessage, { readonly type: 'rows-subscribe' }>[] = []
  const seen = { hellos: 0 }
  let send: (message: RowServerMessage) => void = () => undefined
  const welcome: ServerMessage = {
    type: 'welcome',
    identity: 'idn_1',
    regions: [{ region, head: 0 }],
    memberships: [
      {
        tenant: { id: 'tnt_1', key: 'acme', name: 'Acme' },
        role: CONTRACT_ROLES.member,
        generation,
      },
    ],
    revision: 1,
    roles: [],
    time: 0,
  }
  const snapshot = new Uint8Array(
    RegionDoc.inMemory('tenant', region).doc.export({ mode: 'snapshot' }),
  )
  const server = Bun.serve({
    port: 0,
    fetch: (request, upgrading) =>
      upgrading.upgrade(request) ? undefined : new Response('not a socket', { status: 400 }),
    websocket: {
      message: (socket, data) => {
        const text = String(data)
        const row = decodeRowMessage(rowClientMessage, text)

        if (row.isOk()) {
          if (row.value.type !== 'rows-subscribe') return
          send = (message) => socket.send(encodeRowMessage(rowServerMessage, message))
          subscribes.push(row.value)
          if (answer === 'close') socket.close(4000, 'spec')
          if (answer !== 'complete') return

          socket.send(
            encodeRowMessage(rowServerMessage, {
              type: 'rows',
              region,
              generation,
              sub: row.value.sub,
              unit: `u${subscribes.length}`,
              last: true,
              complete: true,
              upserts: subscribes.length === 1 ? [held] : [],
              removals: [],
            }),
          )

          return
        }

        const message = decodeMessage(clientMessage, text)._unsafeUnwrap()

        if (message.type === 'hello') {
          seen.hellos++
          socket.send(encodeMessage(serverMessage, welcome))
        }
        if (message.type === 'subscribe') {
          socket.send(
            encodeMessage(serverMessage, {
              type: 'updates',
              region,
              bytes: snapshot,
              head: 0,
              snapshot: true,
            }),
          )
        }
      },
    },
  })

  return {
    base: `http://127.0.0.1:${server.port}`,
    subscribes,
    seen,
    send: (message: RowServerMessage) => send(message),
    stop: () => server.stop(true),
  }
}

function runOn(base: string): Run {
  return {
    id: 'spec',
    args: parseArgs([], { SURREAL_URL: 'ws://127.0.0.1:1' }),
    base,
    mailbox: new Mailbox('http://127.0.0.1:1'),
    password: 'unused',
    book: new LatencyBook(),
    counters: { errors: 0, closes: 0, asked: 0, accepted: 0, other: 0, firstReject: undefined },
    sims: [],
    live: new Map(),
    accounts: 0,
    attempted: 0,
    organisations: 0,
    writing: false,
    closing: false,
    gateway: undefined,
    restart: undefined,
  }
}

const account = {
  identity: { id: 'idn_1', email: 'ann@example.test' },
  token: 'token',
  device: 'dev-1',
}

const stops: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(stops.splice(0).map((stop) => stop()))
})

async function opened(answer: RowsAnswer) {
  const served = gateway(answer)
  const run = runOn(served.base)

  stops.push(served.stop)

  const sim = await openSim(run, account, region, 0, 300)

  stops.push(async () => sim?.device?.close())

  return { run, sim, served }
}

describe('openSim', () => {
  it('opens a device once both its snapshot and its rows came: live, and caught up with its rows', async () => {
    const { run, sim } = await opened('complete')

    expect(sim).toBeDefined()
    expect(sim?.rowComplete).toBe(true)
    expect(sim?.generation).toEqual(generation)
    expect(run.live.get(region)).toBe(1)
    expect(run.counters.errors).toBe(0)
  })

  it('subscribes its rows again on the same socket with what it holds when the gateway asks, and takes the next write as a delivery', async () => {
    const { run, sim, served } = await opened('complete')
    const first = served.subscribes[0]

    // A write's commit went unknown: the gateway asks every other device to subscribe again.
    served.send({
      type: 'row-refused',
      region,
      generation,
      sub: first?.sub ?? '',
      reason: 'not-subscribed',
    })
    await vi.waitFor(() => {
      expect(served.subscribes).toHaveLength(2)
    })
    await vi.waitFor(() => {
      expect(sim?.rowComplete).toBe(true)
    })

    const again = served.subscribes[1]

    expect(served.seen.hellos).toBe(1)
    expect(again?.inventory).toEqual([{ table: 'note', id: 'nte_a', version: 1, form: 'plain' }])
    expect(sim?.rows?.sub).toBe(again?.sub)

    // Another device's next write reaches it under the new subscription: one delivery.
    const epoch = run.book.startEpoch()

    run.book.commanded('dev9', 'c1', 'note:nte_b', 1, 0, new Set([sim?.label ?? '']))
    run.book.rowAcked('dev9', 'c1', 1)
    served.send({
      type: 'rows',
      region,
      generation,
      sub: again?.sub ?? '',
      unit: 'u3',
      last: true,
      complete: false,
      upserts: [{ ...held, id: 'nte_b' }],
      removals: [],
    })
    await vi.waitFor(() => {
      expect(run.book.status(epoch)).toEqual({ unacked: 0, undelivered: 0 })
    })
    expect(run.counters.errors).toBe(0)
  })

  it('sends no write under a subscription its rows were subscribed again past while it waited for its id', async () => {
    const { run, sim } = await opened('complete')
    const device = sim?.device
    const generation = sim?.generation

    if (sim === undefined || device === undefined || generation === undefined) {
      throw new Error('the device did not open')
    }

    const stale = sim.rows?.sub
    const sent = vi.spyOn(device, 'rowCommand')

    run.book.startEpoch()

    // The write waits for its note's id; meanwhile the gateway asks for the rows again.
    const writing = write(run, sim)

    subscribeRows(sim, device, generation)
    await writing

    expect(sent.mock.calls.map(([rows]) => rows.sub)).not.toContain(stale)
  })

  it('drops a device whose rows do not complete in time after its snapshot: one error, not live', async () => {
    const { run, sim } = await opened('never')

    expect(sim).toBeUndefined()
    expect(run.counters).toMatchObject({ errors: 1, closes: 0 })
    expect(run.live.get(region)).toBeUndefined()
  })

  it('drops a device whose socket closes between its snapshot and its rows: one error, no close counted', async () => {
    const { run, sim } = await opened('close')

    expect(sim).toBeUndefined()
    expect(run.counters).toMatchObject({ errors: 1, closes: 0 })
    expect(run.live.get(region)).toBeUndefined()
  })
})
