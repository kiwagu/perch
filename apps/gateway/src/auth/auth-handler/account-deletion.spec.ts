import type { ResultAsync } from 'neverthrow'
import { describe, expect, it, vi } from 'vitest'

import { interceptQueries } from '@workspace/data/testing'
import { device_sessionIdFactory } from '@workspace/ids'
import { CONTRACT_ROLES } from '@workspace/kernel'
import { CLOSE } from '@workspace/replica/protocol'
import { z } from '@workspace/zod'

import { ADDRESS_LINK_ATTEMPTS, FAILED_SIGN_INS } from '../../limits/windows'
import { linkToken } from '../../mail/__fixtures__/outbox'
import { admitted } from '../../tenants/__fixtures__/invitations'
import departingMembershipsStatement from '../../tenants/surql/departing-memberships.surql'
import invitationAcceptStatement from '../../tenants/surql/invitation-accept.surql'
import tenantRemoveStatement from '../../tenants/surql/tenant-remove.surql'
import { deviceHeaders, signUpOn } from '../__fixtures__/auth-instance'

import {
  ANN,
  freshAddress,
  heldQueries,
  holdTurn,
  liveSession,
  mountedOnRealAuth,
  PASSWORD,
  pastFloor,
  postTo,
  printedDuring,
  type Sender,
  type SignedInAccount,
  signedInOn,
  signInRequest,
  signUpRequest,
  turnsAsked,
  welcomed,
} from './__fixtures__/mount'
import { failAllButLastSignIn, OUT_OF_LENGTH } from './__fixtures__/out-of-length'
import { SIGN_UP_FLOOR_MS } from './sign-up'

/** The client address a request comes from, unless a test names another. */
const FROM = '203.0.113.7'

/** Another client address, which nothing from `FROM` charges. */
const ELSEWHERE = '203.0.113.8'

/** An account of its own, which a test makes a member of Ann's organisation. */
const BOB = 'bob@example.test'

/** A third account, which a test invites into an organisation Ann belongs to. */
const CAT = 'cat@example.test'

const HOUR_MS = 60 * 60 * 1000
const MINUTE_MS = 60 * 1000

type Mounted = Awaited<ReturnType<typeof mountedOnRealAuth>>

/** A request to delete the account from `sender`'s device, confirmed by `password`. */
const askToDelete = (sender: Sender, password = PASSWORD) =>
  postTo('/auth/request-account-deletion', { password }, sender)

/** A press of the deletion page's button with the link's `token`, from `sender` when one is named. */
const press = (token: string, sender?: Sender) => postTo('/auth/delete-account', { token }, sender)

/** Asks to delete `account`'s account from its laptop and answers the token of the link mailed to it. */
async function deletionLink(mounted: Mounted, account: Sender, email = ANN): Promise<string> {
  const seen = (await mounted.outbox.to(email)).length

  expect((await mounted.route(askToDelete(account), FROM))?.status).toBe(202)

  return linkToken(await mounted.outbox.next(email, seen))
}

/** What a command a test starts from answers; one that fails fails the test. */
async function done<T, E>(command: ResultAsync<T, E>): Promise<T> {
  return (await command)._unsafeUnwrap()
}

/** `invitee`, signed in with `email`, joins the organisation `key` through `actor`'s invitation. */
function joins(
  mounted: Mounted,
  actor: SignedInAccount,
  key: string,
  invitee: SignedInAccount,
  email: string,
) {
  return admitted(mounted.organisations, {
    actor: actor.identity,
    key,
    invitee: { id: invitee.identity, email },
  })
}

/** Whether `account`'s identity still signs in with its email. */
async function stillThere(mounted: Mounted, account: SignedInAccount, email = ANN) {
  return (await mounted.sessions.identityOf(email))._unsafeUnwrap() === account.identity
}

describe('authHandler, the request to delete the account', () => {
  it("mails the link to the account's own email, linking to the deletion screen, and answers 202 with no body, the account staying as it is", async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])
    const answer = await mounted.route(askToDelete(ann.on('laptop')), FROM)

    expect(answer?.status).toBe(202)
    expect(await answer?.text()).toBe('')

    const mail = await mounted.outbox.next(ANN, 1)
    const link = new URL(/https?:\/\/\S+/.exec(mail.text)?.[0] ?? expect.unreachable('a link'))

    expect(mail.to).toBe(ANN)
    expect(mail.subject).toBe('Delete your Perch account')
    expect(link.origin + link.pathname).toBe('http://localhost/delete-account')
    expect(link.searchParams.get('token')).toBeTruthy()
    expect(await stillThere(mounted, ann)).toBe(true)
    expect((await mounted.sessions.read(ann.tokens.get('laptop') ?? '')).kind).toBe('session')
    expect(mounted.closes).toEqual([])
  })

  it('refuses a wrong password with invalid-credentials, mailing nothing, and counts it as a failed sign-in', async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])

    for (const password of ['Wrong-pass-1', 'Wrong-pass-2']) {
      const wrong = await mounted.route(askToDelete(ann.on('laptop'), password), FROM)

      expect(wrong?.status).toBe(400)
      expect(await wrong?.json()).toEqual({ code: 'invalid-credentials' })
    }

    expect(await mounted.outbox.to(ANN)).toHaveLength(1)

    // The rest of the email's failed sign-ins, spent by sign-ins.
    for (let n = 2; n < FAILED_SIGN_INS.limit; n += 1) {
      expect(
        (await mounted.route(signInRequest(ANN, 'Wrong-pass-1', 'desk'), ELSEWHERE))?.status,
      ).toBe(401)
    }

    expect(
      (await mounted.route(signInRequest(ANN, PASSWORD, 'desk'), freshAddress()))?.status,
    ).toBe(429)
  }, 30_000)

  it('answers a body that names no password bad-request', async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])
    const answer = await mounted.route(
      postTo('/auth/request-account-deletion', {}, ann.on('laptop')),
      FROM,
    )

    expect(answer?.status).toBe(400)
    expect(await answer?.json()).toEqual({ code: 'bad-request' })
  })

  it("forgets none of the account's failed sign-ins at a right password", async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])

    await failAllButLastSignIn((request, from) => mounted.route(request, from), ANN, FROM)
    expect((await mounted.route(askToDelete(ann.on('laptop')), FROM))?.status).toBe(202)
    // The right password forgot nothing: the next failure is the last allowed, and the sign-in waits.
    expect(
      (await mounted.route(signInRequest(ANN, 'Wrong-pass-word-9', 'desk'), FROM))?.status,
    ).toBe(401)
    expect(
      (await mounted.route(signInRequest(ANN, PASSWORD, 'desk'), freshAddress()))?.status,
    ).toBe(429)
  }, 60_000)

  it.each(OUT_OF_LENGTH)(
    'refuses %s as a wrong one, mailing nothing, and counts it as a failed sign-in',
    async (_, password) => {
      const mounted = await mountedOnRealAuth()
      const ann = await signedInOn(mounted, ANN, ['laptop'])

      await failAllButLastSignIn((request, from) => mounted.route(request, from), ANN, FROM)

      const refused = await mounted.route(askToDelete(ann.on('laptop'), password), FROM)

      expect(refused?.status).toBe(400)
      expect(await refused?.json()).toEqual({ code: 'invalid-credentials' })
      // The sign-up's mail alone: no mail to delete the account.
      expect(await mounted.outbox.to(ANN)).toHaveLength(1)
      // That last failure spent the account's failed sign-ins.
      expect(
        (await mounted.route(signInRequest(ANN, PASSWORD, 'desk'), freshAddress()))?.status,
      ).toBe(429)
    },
    60_000,
  )

  it('answers last-admin to the only admin of an organisation with other members, mailing nothing, until they are removed', async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])
    const bob = await signedInOn(mounted, BOB, ['desk'])

    await done(mounted.organisations.create({ identity: ann.identity, key: 'acme', name: 'Acme' }))
    await joins(mounted, ann, 'acme', bob, BOB)

    const refused = await mounted.route(askToDelete(ann.on('laptop')), FROM)

    expect(refused?.status).toBe(409)
    expect(await refused?.json()).toEqual({ code: 'last-admin' })
    expect(await mounted.outbox.to(ANN)).toHaveLength(1)

    await done(
      mounted.organisations.remove({ actor: ann.identity, key: 'acme', identity: bob.identity }),
    )

    expect((await mounted.route(askToDelete(ann.on('laptop')), FROM))?.status).toBe(202)
    await mounted.outbox.next(ANN, 1)
  })

  it('takes three requests of an account within a quarter of an hour; the fourth answers rate-limited and mails nothing', async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])

    for (let n = 0; n < 3; n += 1) {
      expect(
        (await mounted.route(askToDelete(ann.on('laptop')), n === 1 ? ELSEWHERE : FROM))?.status,
      ).toBe(202)
    }

    await mounted.outbox.next(ANN, 3)

    // From an address of its own, whose checks and mails are untouched: only the account refuses it.
    const fourth = await mounted.route(askToDelete(ann.on('laptop')), freshAddress())

    expect(fourth?.status).toBe(429)
    expect(await fourth?.json()).toEqual({ code: 'rate-limited' })
    expect(fourth?.headers.get('retry-after')).toBeTruthy()
    expect(await mounted.outbox.to(ANN)).toHaveLength(4)
    await mounted.clock.advance(15 * MINUTE_MS)
    expect((await mounted.route(askToDelete(ann.on('laptop')), FROM))?.status).toBe(202)
  }, 30_000)

  it('replaces an earlier request: only the newest link deletes the account', async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])
    const first = await deletionLink(mounted, ann.on('laptop'))
    const second = await deletionLink(mounted, ann.on('laptop'))
    const refused = await mounted.route(press(first), FROM)

    expect(refused?.status).toBe(401)
    expect(await refused?.json()).toEqual({ code: 'link-invalid' })
    expect(await stillThere(mounted, ann)).toBe(true)
    expect((await mounted.route(press(second), FROM))?.status).toBe(200)
  })

  it('answers a request without a live session of its device 401', async () => {
    const mounted = await mountedOnRealAuth()
    const answer = await mounted.route(
      askToDelete({ device: 'laptop', token: 'no-such-token' }),
      FROM,
    )

    expect(answer?.status).toBe(401)
    expect(await mounted.outbox.sent()).toEqual([])
  })
})

describe('authHandler, the deletion of an account by its link', () => {
  it('ends every session and closes every socket with 4001 before the rows go, then deletes the account, whose email signs up again; answers 200 with the identity', async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop', 'phone'])
    const token = await deletionLink(mounted, ann.on('laptop'))

    mounted.steps.splice(0)

    // Another browser, signed in to nobody, opens the link.
    const answer = await mounted.route(press(token, { device: 'kiosk' }), FROM)

    expect(answer?.status).toBe(200)
    expect(await answer?.json()).toEqual({ identity: ann.identity })
    // The sessions end and the sockets close inside the departure, once it is allowed and before
    // it writes (`Organisations.leaveAll`'s `before`), and the rows go after it.
    // Once the rows went, the sockets close once more: a device signed in meanwhile is closed too.
    expect(mounted.steps).toEqual([
      'departure',
      'sessions ended',
      `sockets closed ${CLOSE.revoked}`,
      'rows removed',
      `sockets closed ${CLOSE.revoked}`,
    ])
    expect(mounted.closes).toEqual([
      [ann.identity, undefined, CLOSE.revoked],
      [ann.identity, undefined, CLOSE.revoked],
    ])

    for (const device of ['laptop', 'phone']) {
      expect(ann.sockets.get(device)?.ended).toEqual([CLOSE.revoked])
      expect((await mounted.sessions.read(ann.tokens.get(device) ?? '')).kind).toBe('none')
    }

    expect((await mounted.sessions.identityOf(ANN))._unsafeUnwrap()).toBeUndefined()
    expect((await mounted.route(signInRequest(ANN, PASSWORD, 'desk'), FROM))?.status).toBe(401)
    expect(
      (
        await pastFloor(
          mounted.clock,
          mounted.route(signUpRequest(ANN), ELSEWHERE),
          SIGN_UP_FLOOR_MS,
        )
      )?.status,
    ).toBe(202)
    // The new account's verification mail, after the old one's notice: its teardown took the
    // jobs of the old account's other mails.
    await mounted.outbox.next(ANN, 1)
  }, 30_000)

  it('closes with 4001, once the account is gone, a device that signed in while its departure was under way, and refuses a hello still in flight', async () => {
    const held = heldQueries()
    const mounted = await mountedOnRealAuth({ organisationsDirectory: held.directory })
    const ann = await signedInOn(mounted, ANN, ['laptop'])

    await done(mounted.organisations.create({ identity: ann.identity, key: 'solo', name: 'Solo' }))

    const token = await deletionLink(mounted, ann.on('laptop'))
    const removal = held.hold((text) => text === tenantRemoveStatement)
    const pressing = mounted.route(press(token), FROM)

    // The departure ended the sessions and closed the sockets, and waits to remove the
    // organisation: the account and its password are still there.
    await vi.waitFor(() => expect(removal.paused()).toBe(true))
    expect(ann.sockets.get('laptop')?.ended).toEqual([CLOSE.revoked])

    // A sign-in takes no turn of the account: another device signs in, and its socket says hello.
    const signedIn = await mounted.route(signInRequest(ANN, PASSWORD, 'desk'), FROM)

    expect(signedIn?.status).toBe(200)

    const deskToken = z.object({ token: z.string() }).parse(await signedIn?.json()).token
    const hello = mounted.registry.epoch()

    expect((await mounted.sessions.read(deskToken)).kind).toBe('session')

    const desk =
      welcomed(
        mounted.registry,
        ann.identity,
        'desk',
        await liveSession(mounted.sessions, deskToken),
        hello,
      ) ?? expect.unreachable('the desk is welcomed')
    // A third device's hello is under way: it read the epoch, its session not read yet.
    const inFlight = mounted.registry.epoch()

    removal.release()
    expect((await pressing)?.status).toBe(200)
    expect(desk.ended).toEqual([CLOSE.revoked])
    expect((await mounted.sessions.read(deskToken)).kind).toBe('none')
    expect(
      welcomed(
        mounted.registry,
        ann.identity,
        'tablet',
        device_sessionIdFactory.create(),
        inFlight,
      ),
    ).toBeUndefined()
    expect(mounted.registry.forIdentity(ann.identity)).toEqual([])
  })

  it('tells the email the account had, in its language, naming nothing else and carrying no link', async () => {
    const mounted = await mountedOnRealAuth()
    const signedUp = await signUpOn(mounted.auth, ANN, deviceHeaders('laptop'), { locale: 'es' })
    const token = await deletionLink(mounted, { device: 'laptop', token: signedUp.token })

    expect((await mounted.route(press(token), FROM))?.status).toBe(200)

    // The teardown took the jobs of the account's earlier mails: the notice is the one left.
    const notice = await mounted.outbox.next(ANN, 0)

    expect(notice.to).toBe(ANN)
    expect(notice.subject).toBe('Tu cuenta de Perch fue eliminada')
    expect(notice.html).toContain('lang="es"')
    expect(notice.html).not.toContain('<a')
    expect(notice.text).not.toMatch(/https?:/)
  })

  it('takes the account out of its organisations: one it alone belongs to goes whole, another keeps its other members', async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])
    const bob = await signedInOn(mounted, BOB, ['desk'])
    const { organisations } = mounted

    await done(organisations.create({ identity: ann.identity, key: 'solo', name: 'Solo' }))
    await done(organisations.create({ identity: bob.identity, key: 'shared', name: 'Shared' }))
    await joins(mounted, bob, 'shared', ann, ANN)

    const token = await deletionLink(mounted, ann.on('laptop'))

    expect((await mounted.route(press(token), FROM))?.status).toBe(200)
    expect((await organisations.membershipsOf(ann.identity))._unsafeUnwrap().memberships).toEqual(
      [],
    )
    expect(
      (await organisations.membersOf({ actor: bob.identity, key: 'shared' }))
        ._unsafeUnwrap()
        .map((member) => member.identity.email),
    ).toEqual([BOB])
    // The organisation Ann alone belonged to went, so its key is free again.
    expect(
      (await organisations.create({ identity: bob.identity, key: 'solo', name: 'Solo' })).isOk(),
    ).toBe(true)
  })

  it('answers link-invalid to the same link pressed again, deleting nothing more', async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])
    const token = await deletionLink(mounted, ann.on('laptop'))

    expect((await mounted.route(press(token), FROM))?.status).toBe(200)
    await mounted.outbox.next(ANN, 0)

    const again = await mounted.route(press(token), FROM)

    expect(again?.status).toBe(401)
    expect(await again?.json()).toEqual({ code: 'link-invalid' })
    // One notice, the teardown having taken the jobs of the account's earlier mails.
    expect(await mounted.outbox.to(ANN)).toHaveLength(1)
  })

  it('deletes the account once when one link is pressed twice at once', async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])
    const token = await deletionLink(mounted, ann.on('laptop'))
    const answers = await Promise.all([
      mounted.route(press(token), FROM),
      mounted.route(press(token), FROM),
    ])

    expect(answers.map((answer) => answer?.status).sort()).toEqual([200, 401])
    await mounted.outbox.next(ANN, 0)
    // One notice, the teardown having taken the jobs of the account's earlier mails.
    expect(await mounted.outbox.to(ANN)).toHaveLength(1)
  })

  it('answers link-expired to a link an hour old, and deletes nothing', async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])
    const token = await deletionLink(mounted, ann.on('laptop'))

    await mounted.clock.advance(HOUR_MS - 1)
    expect((await mounted.accountDeletions.read(token))._unsafeUnwrap().kind).toBe('deletion')
    await mounted.clock.advance(1)

    const expired = await mounted.route(press(token), FROM)

    expect(expired?.status).toBe(401)
    expect(await expired?.json()).toEqual({ code: 'link-expired' })
    expect(await stillThere(mounted, ann)).toBe(true)
  })

  it('answers link-invalid once the account changed its password since the mail was sent', async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])
    const token = await deletionLink(mounted, ann.on('laptop'))
    const changed = await mounted.route(
      postTo(
        '/auth/change-password',
        { currentPassword: PASSWORD, password: 'New-pass-word-2' },
        ann.on('laptop'),
      ),
      FROM,
    )

    expect(changed?.status).toBe(204)

    const refused = await mounted.route(press(token), FROM)

    expect(refused?.status).toBe(401)
    expect(await refused?.json()).toEqual({ code: 'link-invalid' })
    expect(await stillThere(mounted, ann)).toBe(true)
  })

  it('answers last-admin to a press while the account is the only admin of an organisation with others, deleting nothing and keeping the link, which deletes once they are gone', async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])
    const bob = await signedInOn(mounted, BOB, ['desk'])

    await done(mounted.organisations.create({ identity: ann.identity, key: 'acme', name: 'Acme' }))

    const token = await deletionLink(mounted, ann.on('laptop'))

    await joins(mounted, ann, 'acme', bob, BOB)

    const refused = await mounted.route(press(token), FROM)

    expect(refused?.status).toBe(409)
    expect(await refused?.json()).toEqual({ code: 'last-admin' })
    expect(await stillThere(mounted, ann)).toBe(true)
    expect((await mounted.sessions.read(ann.tokens.get('laptop') ?? '')).kind).toBe('session')
    expect(mounted.closes).toEqual([])
    expect(await mounted.outbox.to(ANN)).toHaveLength(2)

    await done(
      mounted.organisations.remove({ actor: ann.identity, key: 'acme', identity: bob.identity }),
    )

    expect((await mounted.route(press(token), FROM))?.status).toBe(200)
    expect((await mounted.sessions.identityOf(ANN))._unsafeUnwrap()).toBeUndefined()
  })

  it('answers last-admin to a press an invitation overtook before the turns of its memberships, spending nothing: the link stays pending and the sessions alive, and it deletes once the member is removed', async () => {
    /** The steps the mount kept so far, once it is up. */
    const watched = { steps: (): readonly string[] => [] }
    /** The reads of the departing memberships since the press asked for the departure. */
    let departureReads = 0
    /** Holds the next membership an accepted invitation writes, while it is set. */
    let held: { readonly gate: Promise<void>; readonly reached: () => void } | undefined
    const mounted = await mountedOnRealAuth({
      organisationsDirectory: (local) =>
        interceptQueries(local, (text) => {
          if (text === departingMembershipsStatement && watched.steps().includes('departure')) {
            departureReads += 1
          }

          if (text === invitationAcceptStatement && held !== undefined) {
            const { gate, reached } = held

            held = undefined
            reached()

            return gate
          }
        }),
    })

    watched.steps = () => mounted.steps

    const ann = await signedInOn(mounted, ANN, ['laptop'])
    const bob = await signedInOn(mounted, BOB, ['desk'])

    await done(mounted.organisations.create({ identity: ann.identity, key: 'acme', name: 'Acme' }))

    const token = await deletionLink(mounted, ann.on('laptop'))
    const invitation = await done(
      mounted.organisations.invitations.invite({
        actor: ann.identity,
        key: 'acme',
        email: BOB,
        role: CONTRACT_ROLES.member,
      }),
    )
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const writing = new Promise<void>((reached) => {
      held = { gate, reached }
    })
    // Bob's acceptance holds acme's turn, his membership not written yet.
    const accepting = done(
      mounted.organisations.invitations.accept({
        identity: bob.identity,
        invitation: invitation.id,
      }),
    )

    await writing
    mounted.steps.splice(0)

    const pressing = mounted.route(press(token), FROM)

    // The press's departure found acme and waits for its turn, which the acceptance holds.
    await vi.waitFor(() => expect(departureReads).toBe(1))
    release()
    await accepting

    const refusal = await pressing

    expect(refusal?.status).toBe(409)
    expect(await refusal?.json()).toEqual({ code: 'last-admin' })
    // Nothing of the deletion took effect.
    expect(mounted.steps).toEqual(['departure'])
    expect(mounted.closes).toEqual([])
    expect(ann.sockets.get('laptop')?.ended).toEqual([])
    expect((await mounted.sessions.read(ann.tokens.get('laptop') ?? '')).kind).toBe('session')
    expect(await stillThere(mounted, ann)).toBe(true)

    await done(
      mounted.organisations.remove({ actor: ann.identity, key: 'acme', identity: bob.identity }),
    )

    expect((await mounted.route(press(token), FROM))?.status).toBe(200)
    expect((await mounted.sessions.identityOf(ANN))._unsafeUnwrap()).toBeUndefined()
  })

  it('answers link-expired to a link that expired while its departure waited for the turn of an organisation, spending nothing', async () => {
    /** The steps the mount kept so far, once it is up. */
    const watched = { steps: (): readonly string[] => [] }
    /** The reads of the departing memberships since the press asked for the departure. */
    let departureReads = 0
    /** Holds the next membership an accepted invitation writes, while it is set. */
    let held: { readonly gate: Promise<void>; readonly reached: () => void } | undefined
    const mounted = await mountedOnRealAuth({
      organisationsDirectory: (local) =>
        interceptQueries(local, (text) => {
          if (text === departingMembershipsStatement && watched.steps().includes('departure')) {
            departureReads += 1
          }

          if (text === invitationAcceptStatement && held !== undefined) {
            const { gate, reached } = held

            held = undefined
            reached()

            return gate
          }
        }),
    })

    watched.steps = () => mounted.steps

    const ann = await signedInOn(mounted, ANN, ['laptop'])
    const bob = await signedInOn(mounted, BOB, ['desk'])

    const cat = await signedInOn(mounted, CAT, ['tablet'])

    await done(mounted.organisations.create({ identity: bob.identity, key: 'shared', name: 'S' }))
    await joins(mounted, bob, 'shared', ann, ANN)

    const token = await deletionLink(mounted, ann.on('laptop'))
    const invitation = await done(
      mounted.organisations.invitations.invite({
        actor: bob.identity,
        key: 'shared',
        email: CAT,
        role: CONTRACT_ROLES.member,
      }),
    )
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const writing = new Promise<void>((reached) => {
      held = { gate, reached }
    })
    // Cat's acceptance of Bob's invitation holds the turn of the organisation Ann belongs to.
    const accepting = done(
      mounted.organisations.invitations.accept({
        identity: cat.identity,
        invitation: invitation.id,
      }),
    )

    await writing
    mounted.steps.splice(0)

    const pressing = mounted.route(press(token), FROM)

    // The press's departure found the organisation and waits for its turn.
    await vi.waitFor(() => expect(departureReads).toBe(1))
    await mounted.clock.advance(HOUR_MS)
    release()
    await accepting

    const expired = await pressing

    expect(expired?.status).toBe(401)
    expect(await expired?.json()).toEqual({ code: 'link-expired' })
    // Nothing of the deletion took effect.
    expect(mounted.steps).toEqual(['departure'])
    expect(mounted.closes).toEqual([])
    expect((await mounted.sessions.read(ann.tokens.get('laptop') ?? '')).kind).toBe('session')
    expect(await stillThere(mounted, ann)).toBe(true)
    expect(
      (await mounted.organisations.membershipsOf(ann.identity))
        ._unsafeUnwrap()
        .memberships.map((membership) => membership.tenant.key),
    ).toEqual(['shared'])
  })

  it("answers link-invalid to a token the gateway did not sign as a deletion, a verification link's among them", async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])
    const token = await deletionLink(mounted, ann.on('laptop'))
    const verification = linkToken(
      (await mounted.outbox.to(ANN))[0] ?? expect.unreachable('a mail'),
    )
    const [header, payload] = token.split('.')

    for (const forged of ['not-a-token', verification, `${header}.${payload}.c2lnbmF0dXJl`]) {
      const refused = await mounted.route(press(forged), FROM)

      expect(refused?.status).toBe(401)
      expect(await refused?.json()).toEqual({ code: 'link-invalid' })
    }

    // Nor does the confirmation of a new email take a deletion's token for one of its own.
    const crossed = await mounted.route(postTo('/auth/confirm-email', { token }), ELSEWHERE)

    expect(crossed?.status).toBe(401)
    expect(await stillThere(mounted, ann)).toBe(true)
  })

  it('answers a body that names no token bad-request', async () => {
    const mounted = await mountedOnRealAuth()

    for (const body of [{}, { token: '' }, { token: 7 }]) {
      const answer = await mounted.route(postTo('/auth/delete-account', body), FROM)

      expect(answer?.status).toBe(400)
      expect(await answer?.json()).toEqual({ code: 'bad-request' })
    }
  })

  it("takes an address's attempts the contract allows within its window, and answers the next rate-limited", async () => {
    const mounted = await mountedOnRealAuth()

    for (let n = 0; n < ADDRESS_LINK_ATTEMPTS.limit; n += 1) {
      expect((await mounted.route(press(`not-a-token-${n}`), FROM))?.status).toBe(401)
    }

    const limited = await mounted.route(press('not-a-token'), FROM)

    expect(limited?.status).toBe(429)
    expect(await limited?.json()).toEqual({ code: 'rate-limited' })
    // The confirmations of a new email count on their own.
    expect((await mounted.route(postTo('/auth/confirm-email', { token: 'x' }), FROM))?.status).toBe(
      401,
    )
    expect((await mounted.route(press('not-a-token'), ELSEWHERE))?.status).toBe(401)
    await mounted.clock.advance(ADDRESS_LINK_ATTEMPTS.windowMs)
    expect((await mounted.route(press('not-a-token'), FROM))?.status).toBe(401)
  })

  it('answers link-expired to a link that expired while the deletion waited for the account', async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])
    const token = await deletionLink(mounted, ann.on('laptop'))
    const asked = turnsAsked(mounted.turns)
    const release = await holdTurn(mounted.turns, ann.identity)
    const pressing = mounted.route(press(token), FROM)

    await vi.waitFor(() => expect(asked(ann.identity)).toBe(2))
    await mounted.clock.advance(HOUR_MS)
    release()

    const expired = await pressing

    expect(expired?.status).toBe(401)
    expect(await expired?.json()).toEqual({ code: 'link-expired' })
    expect(await stillThere(mounted, ann)).toBe(true)
  })

  it("leaves Better Auth's own deletion of a user out of reach: 404, the account staying", async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])

    for (const method of ['GET', 'POST']) {
      const answer = await mounted.route(
        new Request('http://gateway.test/auth/delete-user', {
          method,
          headers: { authorization: `Bearer ${ann.tokens.get('laptop') ?? ''}` },
        }),
        FROM,
      )

      expect(answer?.status).toBe(404)
      expect(await answer?.json()).toEqual({ code: 'not-found' })
    }

    expect(await stillThere(mounted, ann)).toBe(true)
  })

  it('logs, prints and answers nothing of the email, the token or the password', async () => {
    const mounted = await mountedOnRealAuth()
    const ann = await signedInOn(mounted, ANN, ['laptop'])
    const { result: token, printed } = await printedDuring(async () => {
      await mounted.route(askToDelete(ann.on('laptop'), 'Wrong-pass-1'), FROM)

      const link = await deletionLink(mounted, ann.on('laptop'))

      await mounted.route(press(link), FROM)
      await mounted.route(press(link), FROM)

      return link
    })
    const told = `${printed}\n${JSON.stringify(mounted.logs)}`

    for (const secret of [ANN, token, PASSWORD, 'Wrong-pass-1']) {
      expect(told).not.toContain(secret)
    }
  })
})
