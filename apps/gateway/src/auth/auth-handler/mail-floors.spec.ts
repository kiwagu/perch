import { describe, expect, it, onTestFinished, vi } from 'vitest'

import type { LocalDb } from '@workspace/data'
import { interceptQueries } from '@workspace/data/testing'

import { isMailEnqueue } from '../../mail/__fixtures__/mail-enqueue'

import {
  ARGON2_WAIT,
  mountedOnRealAuth,
  PASSWORD,
  postTo,
  resendRequest,
  signedInOn,
  signUpRequest,
} from './__fixtures__/mount'
import { CHANGE_EMAIL_FLOOR_MS } from './email-change'
import { RESET_REQUEST_FLOOR_MS } from './password-reset'
import { SIGN_UP_FLOOR_MS } from './sign-up'

const FROM = '203.0.113.7'
const ANN = 'ann@example.test'
const BOB = 'bob@example.test'

/** How long a test of real sign-ups may run: its waits for argon2, then the floor. */
const REAL_SIGN_UPS_MS = 30_000

/** How the queue of the account mails behaves under a test: it never answers, or it fails. */
type Queue = 'held' | 'failing'

/**
 * A mount whose mails are queued through a directory that, once `hold()` is called, holds every
 * queuing until the test ends (`held`) or refuses it (`failing`); before that, and for every other
 * query, it passes, so the accounts a test starts from are verified through their mails first.
 */
async function mountedWithQueue(queue: Queue) {
  let release = (): void => undefined
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const state = { holding: false }
  const queuings: string[] = []
  const directory = (local: LocalDb) =>
    interceptQueries(local, (text) => {
      if (!state.holding || !isMailEnqueue(text)) {
        return undefined
      }

      queuings.push(queue)

      if (queue === 'failing') {
        throw new Error(`the directory refused the mail to ${ANN}`)
      }

      return held
    })
  const mounted = await mountedOnRealAuth({ directory })

  // The fixture's close waits for every mail started to be queued: a held one is let go first.
  onTestFinished(() => release())

  return {
    ...mounted,
    queuings,
    hold: () => {
      state.holding = true
    },
  }
}

/** What an answer says to whoever asked: its status, its body and the names of its headers. */
async function shapeOf(answer: Response | undefined) {
  return {
    status: answer?.status,
    body: await answer?.text(),
    headers: [...(answer?.headers.keys() ?? [])].sort(),
  }
}

describe.each<Queue>(['held', 'failing'])('the mail answers with a %s queue', (queue) => {
  it(
    'answer a new and a taken email alike at the sign-up floor, whatever the queuing does',
    async () => {
      const mounted = await mountedWithQueue(queue)

      // Ann's account exists: her email is taken.
      await signedInOn(mounted, ANN, ['laptop'])
      mounted.hold()

      let settled = 0
      const up = (email: string) =>
        mounted.route(signUpRequest(email), FROM).finally(() => {
          settled += 1
        })
      const pending = [up(ANN), up(BOB)]

      await vi.waitFor(() => expect(mounted.clock.pending()).toBe(2), ARGON2_WAIT)
      expect(settled).toBe(0)
      await mounted.clock.advance(SIGN_UP_FLOOR_MS)

      const [taken, fresh] = await Promise.all(pending.map(async (each) => shapeOf(await each)))

      expect(fresh).toEqual(taken)
      expect(fresh?.status).toBe(202)
      // Bob's verification mail was started and never queued; the taken email's sends none.
      await vi.waitFor(() => expect(mounted.queuings).toHaveLength(1))
      expect(await mounted.outbox.to(BOB)).toEqual([])
    },
    REAL_SIGN_UPS_MS,
  )

  it('answer a reset of a known and of an unknown email alike at its floor', async () => {
    const mounted = await mountedWithQueue(queue)

    await signedInOn(mounted, ANN, ['laptop'])
    mounted.hold()

    const before = mounted.queuings.length
    let settled = 0
    const ask = (email: string) =>
      mounted.route(postTo('/auth/request-password-reset', { email }), FROM).finally(() => {
        settled += 1
      })
    const pending = [ask(ANN), ask('nobody@example.test')]

    await vi.waitFor(() => expect(mounted.clock.pending()).toBe(2), ARGON2_WAIT)
    expect(settled).toBe(0)
    await mounted.clock.advance(RESET_REQUEST_FLOOR_MS)

    const [known, unknown] = await Promise.all(pending.map(async (each) => shapeOf(await each)))

    expect(known).toEqual(unknown)
    expect(known?.status).toBe(202)
    // The known email's reset mail was started.
    await vi.waitFor(() => expect(mounted.queuings.length).toBe(before + 1))
  })

  it('answer the resend to an unverified and to an unknown email alike', async () => {
    const mounted = await mountedWithQueue(queue)

    mounted.hold()

    const signedUp = mounted.route(signUpRequest(BOB), FROM)

    await vi.waitFor(() => expect(mounted.clock.pending()).toBe(1), ARGON2_WAIT)
    await mounted.clock.advance(SIGN_UP_FLOOR_MS)
    expect((await signedUp)?.status).toBe(202)

    const unverified = await shapeOf(await mounted.route(resendRequest(BOB), FROM))
    const unknown = await shapeOf(await mounted.route(resendRequest('nobody@example.test'), FROM))

    expect(unverified).toEqual(unknown)
    expect(unverified.status).toBe(202)
  })

  it('answer a change to a free and to a taken email alike at its floor', async () => {
    const mounted = await mountedWithQueue(queue)
    const ann = await signedInOn(mounted, ANN, ['laptop'])

    await signedInOn(mounted, BOB, ['desk'])
    mounted.hold()

    const before = mounted.queuings.length
    let settled = 0
    const change = (email: string) =>
      mounted
        .route(postTo('/auth/change-email', { email, password: PASSWORD }, ann.on('laptop')), FROM)
        .finally(() => {
          settled += 1
        })
    const free = change('ann.free@example.test')

    await vi.waitFor(() => expect(mounted.clock.pending()).toBe(1), ARGON2_WAIT)
    expect(settled).toBe(0)
    await mounted.clock.advance(CHANGE_EMAIL_FLOOR_MS)

    const freeAnswer = await shapeOf(await free)
    const taken = change(BOB)

    await vi.waitFor(() => expect(mounted.clock.pending()).toBe(1), ARGON2_WAIT)
    expect(settled).toBe(1)
    await mounted.clock.advance(CHANGE_EMAIL_FLOOR_MS)

    expect(await shapeOf(await taken)).toEqual(freeAnswer)
    expect(freeAnswer.status).toBe(202)
    // Only the free email's confirmation was started.
    await vi.waitFor(() => expect(mounted.queuings.length).toBe(before + 1))
  })
})
