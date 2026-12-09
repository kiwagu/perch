import { afterEach, describe, expect, it } from 'vitest'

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
  rowClientMessage,
  rowServerMessage,
} from '@workspace/replica/rows'

import { LatencyBook, parseArgs } from '../metrics'

import { openSim } from './devices'
import type { Run } from './state'

const region = 'tenant:acme'
const generation = { at: '2026-12-09T10:00:00.000Z', id: 'mbr_1' }

/** What the gateway does with a device's subscription to the rows. */
type RowsAnswer = 'complete' | 'never' | 'close'

/**
 * A gateway that welcomes each hello as a member of acme, answers a region subscribe with an
 * empty snapshot and a rows subscribe as `answer` says.
 */
function gateway(answer: RowsAnswer) {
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
          if (answer === 'close') socket.close(4000, 'spec')
          if (answer !== 'complete') return

          socket.send(
            encodeRowMessage(rowServerMessage, {
              type: 'rows',
              region,
              generation,
              sub: row.value.sub,
              unit: 'u1',
              last: true,
              complete: true,
              upserts: [],
              removals: [],
            }),
          )

          return
        }

        const message = decodeMessage(clientMessage, text)._unsafeUnwrap()

        if (message.type === 'hello') socket.send(encodeMessage(serverMessage, welcome))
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

  return { base: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) }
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

  return { run, sim }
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
