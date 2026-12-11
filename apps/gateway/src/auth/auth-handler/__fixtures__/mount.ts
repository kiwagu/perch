/**
 * The set-ups of the auth mount's specs: the mount over a stand-in for Better Auth, or over a real
 * instance on an embedded directory with the gateway's sessions, limits, sockets and turns, and the
 * organisations an account's deletion leaves; an account with its verification link; a sign-up
 * and a resend as the web sends them; a connection that records its closes; and what a run prints.
 */

import { inspect } from 'node:util'

import { errAsync, okAsync } from 'neverthrow'
import { expect, onTestFinished, vi } from 'vitest'

import { dataError, type LocalDb, openLocalDb, tenantDatabase } from '@workspace/data'
import { nodeEngines } from '@workspace/data/engines/node'
import { interceptQueries, readSchema } from '@workspace/data/testing'
import { type DeviceSessionId, type IdentityId, identityIdFactory, idSchemas } from '@workspace/ids'
import { type ManualClock, manualClock } from '@workspace/replica/testing'

import { NAMESPACE } from '../../../config'
import { KeyedTurns } from '../../../keyed-turns'
import { RequestLimits } from '../../../limits/request-limits'
import { linkToken, type Outbox } from '../../../mail/__fixtures__/outbox'
import { ConnectionRegistry, type MembershipsListener } from '../../../sync/connections'
import { specInvitations } from '../../../tenants/__fixtures__/invitations'
import { invitedTo } from '../../../tenants/__fixtures__/invited-language'
import { noMembershipRows } from '../../../tenants/__fixtures__/no-rows'
import { specRetell } from '../../../tenants/__fixtures__/retell'
import { AccountDeparture } from '../../../tenants/account-departure'
import { InvitedLanguage } from '../../../tenants/invited-language'
import { MembershipTurns, Organisations } from '../../../tenants/organisations'
import { TenantDatabases } from '../../../tenants/tenant-databases'
import {
  AUTH_SECRET,
  accountServicesOf,
  deviceHeaders,
  type OpenAuthOptions,
  openAuth,
  signUpOn,
} from '../../__fixtures__/auth-instance'
import identityLocaleStatement from '../../__fixtures__/identity-locale.surql'
import { AccountTeardown } from '../../account-teardown'
import type { AuthInstance } from '../../auth-instance'
import { AuthSessions } from '../../auth-sessions'
import { PasskeyRows } from '../../passkey-rows'
import {
  noStartingLanguage,
  STARTING_LANGUAGE_BUDGET_MS,
  type StartingLanguage,
} from '../../starting-language.port'
import sessionsAdmitStatement from '../../surql/device-sessions-admit.surql'
import sessionsAdmitVerifiedStatement from '../../surql/device-sessions-admit-verified.surql'
import challengeEndStatement from '../../surql/two-factor-challenge-end.surql'
import challengeOwnerStatement from '../../surql/two-factor-challenge-owner.surql'
import { TwoFactorRows } from '../../two-factor-rows'
import { twoFactorChallenges } from '../challenge-cookie'
import { type AuthMountDeps, authHandler } from '../mount'
import { passkeyChallenges } from '../passkey-ceremony'

/** The account most specs sign up and verify. */
export const ANN = 'ann@example.test'

/** The password most specs sign up with, which keeps the rules of a new password. */
export const PASSWORD = 'Pass-word-1'

/** The front's origin, which the browser names on every request. */
export const ORIGIN = 'http://localhost'

let freshAddresses = 0

/**
 * A client address no request of the spec came from yet, one of 250 in turn: a probe the email's
 * failed sign-ins should refuse goes out from one, so it meets an address's full credential checks
 * and only the email's limit can answer it 429, whatever the two limits are.
 */
export function freshAddress(): string {
  freshAddresses += 1

  return `192.0.2.${(freshAddresses % 250) + 2}`
}

/**
 * A close the mount asked the registry for: the identity, what it names (a device, the sessions an
 * ending ended, or none for every device of the identity) and the code.
 */
export type Close = readonly [IdentityId, string | readonly DeviceSessionId[] | undefined, number]

/**
 * A stand-in for Better Auth's handler: it keeps every request it is handed and answers each
 * with what `answer` makes of it, once that settles.
 */
export function fakeAuth(answer: (request: Request) => Response | Promise<Response>) {
  const received: Request[] = []

  return {
    received,
    auth: {
      handler: async (request: Request) => {
        received.push(request)

        return answer(request)
      },
    },
  }
}

/**
 * A stand-in for the registry of sync connections: it keeps each close it is asked for, by
 * identity, device and code, and resolves each once `closing` does.
 */
export function fakeConnections(closing: Promise<void> = Promise.resolve()) {
  const closes: Close[] = []

  return {
    closes,
    connections: {
      close: (identity: IdentityId, device: string | undefined, code: number) => {
        closes.push([identity, device, code])

        return closing
      },
    },
  }
}

/**
 * The account every email signs in to over a stand-in for Better Auth: the gateway's reads of an
 * email's credential find it, with one password, before and after the stand-in answers.
 */
export const STAND_IN_ACCOUNT = identityIdFactory.create()

/**
 * An accepted sign-in of `identity` (the stand-in's account unless named), as Better Auth answers
 * one and the device gets it: the raw session token and the account.
 */
export const acceptedSignIn = (identity: IdentityId = STAND_IN_ACCOUNT) => ({
  token: 'raw-token',
  user: { id: identity, email: ANN, name: 'Ann', emailVerified: true },
})

/** An accepted sign-in of the stand-in's account, as Better Auth answers one. */
export const signedInAnswer = (): Response => Response.json(acceptedSignIn())

/** What a stand-in that is not meant to be asked fails with. */
const notHere = () => errAsync(dataError('data:QUERY_FAILED', 'nothing is read here'))

/** The email every verification link names over a stand-in for Better Auth. */
export const STAND_IN_EMAIL = 'stand-in@example.test'

/**
 * A stand-in for the sessions a verification reads: every token reads as the link of a mail to
 * the stand-in's account (`STAND_IN_ACCOUNT`, which the stand-in's credential reads find holding
 * any email), the token itself being Better Auth's, naming `STAND_IN_EMAIL`; no email has an
 * account, no session is read back, no token holds a session, nothing is signed out, every
 * sign-in is judged and admitted as it is, and every verification admitted.
 */
export const noSessions: AuthMountDeps['sessions'] = {
  verificationOf: async (token) => ({
    identity: STAND_IN_ACCOUNT,
    token,
    email: STAND_IN_EMAIL,
  }),
  identityOf: () => okAsync(undefined),
  signedIn: notHere,
  read: async () => ({ kind: 'none' }),
  signOut: notHere,
  revokeAll: notHere,
  admit: () => okAsync({ kind: 'admitted' }),
  judge: () => okAsync('admitted'),
  admitVerified: () => okAsync({ kind: 'admitted' }),
}

/**
 * Stand-ins for the passwords, account links, two-factor challenges and factors, passkeys, mails
 * and an account's deletion, for the specs of the sign-up, the sign-in and the verification over a
 * stand-in for Better Auth: every one of them fails, as none is meant to be asked.
 */
export const noAccounts: Pick<
  AuthMountDeps,
  | 'passwords'
  | 'challenges'
  | 'twoFactor'
  | 'passkeys'
  | 'passkeyChallenges'
  | 'resets'
  | 'emailChanges'
  | 'deletions'
  | 'departure'
  | 'teardown'
  | 'mails'
  | 'profiles'
  | 'startingLanguage'
> = {
  passwords: {
    requestReset: notHere,
    hash: notHere,
    reset: notHere,
    change: notHere,
    matches: notHere,
    // Every email reads alike before and after Better Auth's answer: the stand-in's account, its
    // one password, nothing a confirmation moved or a reset changed.
    credentialOf: () =>
      okAsync({
        identity: STAND_IN_ACCOUNT,
        hash: 'stand-in-hash',
        banned: false,
        secondFactor: false,
        start: undefined,
      }),
  },
  challenges: {
    cookieName: () => Promise.reject(new Error('no challenge is read here')),
    ownerOf: notHere,
    takesCode: notHere,
    end: notHere,
    reclaim: notHere,
  },
  twoFactor: { read: notHere },
  passkeys: { ownerOf: notHere, reclaim: notHere },
  passkeyChallenges: { cookieName: () => Promise.reject(new Error('no passkey is read here')) },
  resets: { read: notHere },
  emailChanges: {
    ask: notHere,
    cancel: notHere,
    read: () => okAsync({ kind: 'invalid' }),
    claim: notHere,
    move: notHere,
  },
  deletions: { ask: notHere, read: () => okAsync({ kind: 'invalid' }), claim: notHere },
  departure: { blocked: notHere, leave: notHere },
  teardown: { addressee: notHere, remove: notHere },
  mails: {
    confirmEmail: () => undefined,
    passwordChangedJob: () => Promise.resolve(undefined),
    emailChangedJob: () => Promise.resolve(undefined),
    deleteAccountJob: () => Promise.resolve(undefined),
    accountDeletedJob: () => undefined,
  },
  profiles: { queue: () => undefined },
  startingLanguage: noStartingLanguage,
}

/**
 * The mount over a stand-in answering `answer`, with real limits on a manual clock and a stand-in
 * registry whose closes resolve once `closing` does.
 */
export function mountedOnFakeAuth(
  answer: (request: Request) => Response | Promise<Response>,
  closing?: Promise<void>,
) {
  const clock = manualClock(1_000)
  const fake = fakeAuth(answer)
  const { closes, connections } = fakeConnections(closing)

  return {
    ...fake,
    clock,
    closes,
    route: authHandler({
      auth: fake.auth,
      sessions: noSessions,
      ...noAccounts,
      publicUrl: ORIGIN,
      limits: new RequestLimits({ clock }),
      connections,
      clock,
      accounts: new KeyedTurns<string>(),
    }),
  }
}

/** What the failed readback of a session says: a token and an address, which nothing passes on. */
export const READBACK_FAILURE = 'MARKER the session of marker-ann@example.test tok_MARKER failed'

export interface RealMountOptions extends OpenAuthOptions {
  /** The readback of the session a verification signed in fails, with `READBACK_FAILURE`. */
  readonly readbackFails?: boolean
  /**
   * What the organisations reach the directory through, made from the directory: a test watches
   * or holds their queries with it.
   */
  readonly organisationsDirectory?: (local: LocalDb) => LocalDb
  /**
   * Stands between the mount and each admission of a sign-in against the limit of devices, given
   * the admission the sessions make: a test holds it, or answers a failure instead.
   */
  readonly admission?: (
    admit: () => ReturnType<AuthSessions['admit']>,
  ) => ReturnType<AuthSessions['admit']>
  /** Every ending of a session by its token fails, as on a directory that takes no writes. */
  readonly signOutFails?: boolean
  /**
   * Stands between the mount and Better Auth's handler, given the handler: a test makes its
   * promise reject once the handler did its work, as a failure Better Auth rethrows outside its
   * router does.
   */
  readonly handler?: (handle: AuthInstance['handler']) => AuthInstance['handler']
  /**
   * Stands between the mount and the starting language of a sign-up, given the real lookup over
   * the directory and the organisations' databases: a test counts its lookups.
   */
  readonly startingLanguage?: (real: StartingLanguage) => StartingLanguage
  /** What the real lookup reaches the directory through, made from it: a test holds its reads. */
  readonly languageReads?: (local: LocalDb) => LocalDb
  /**
   * The real lookup's budget runs on the gateway's clock, as in the gateway. By default it runs on
   * a clock of its own that no test moves, so a count of the gateway clock's timers sees the
   * floors alone.
   */
  readonly budgetOnGatewayClock?: boolean
}

/** The instance each outbox the fixture opened belongs to. */
const INSTANCES = new WeakMap<Outbox, AuthInstance>()

/**
 * The organisations over `directory`, each organisation's database on an embedded engine of its
 * own (closed when the test finishes), and the departure an account's deletion asks of them, as
 * the composition root wires it: `blocked` by the directory's memberships, the departure itself
 * through `Organisations.leaveAll`.
 */
function organisationsOver(directory: LocalDb, onError: (code: string) => void) {
  const databases = new TenantDatabases({
    open: (key) =>
      openLocalDb({
        engines: nodeEngines(),
        url: 'mem://',
        namespace: NAMESPACE,
        database: tenantDatabase(key),
        schema: readSchema('tenant'),
      }),
    clock: manualClock(),
    onError: (error) => onError(error.code),
  })

  onTestFinished(() => databases.close())

  // No device subscribes to a region here: the hub has none to let go of.
  const hub = { retire: () => okAsync(undefined) }
  const organisations = new Organisations({
    directory,
    databases,
    revoke: async () => {},
    rerole: async () => {},
    hub,
    turns: new MembershipTurns(),
    rows: noMembershipRows,
    invitations: specInvitations(directory),
    retell: specRetell(),
  })
  const departure = new AccountDeparture({ directory, databases, hub, rows: noMembershipRows })

  return {
    organisations,
    databases,
    departure: {
      blocked: (identity) => departure.blocked(identity),
      leave: (identity, steps) => organisations.leaveAll(identity, steps),
    } satisfies AuthMountDeps['departure'],
  }
}

/**
 * The mount over a real Better Auth instance on an embedded directory (closed when the test
 * finishes), with the gateway's sessions over it, a real registry of sync connections (`registry`)
 * whose every close the mount asks for is also kept (`closes`), real limits on the instance's
 * clock, the accounts' turns (`turns`), which a test may hold to make work wait, and the
 * organisations (`organisations`) an account's deletion leaves. What a deletion does to the
 * account is kept in order (`steps`): its departure from the organisations asked, its sessions
 * ended, its sockets closed, its rows removed. What the mount answers with (`deps`) is kept too, so
 * another route of a spec answers over the very same services, turns and limits.
 */
export async function mountedOnRealAuth(options: RealMountOptions = {}) {
  const opened = await openAuth(
    options.directory === undefined ? {} : { directory: options.directory },
  )

  onTestFinished(opened.close)
  INSTANCES.set(opened.outbox, opened.auth)

  // The gateway's sessions reach the directory as the instance does: a test holds or fails their
  // statements by the same hook.
  const sessions = new AuthSessions({
    auth: opened.auth,
    directory: opened.directory,
    clock: opened.clock,
    secret: AUTH_SECRET,
  })
  const failures: string[] = []
  const registry = new ConnectionRegistry({ onFailure: (error) => failures.push(error.code) })
  const closes: Close[] = []
  const accounts = accountServicesOf(opened)
  const turns = new KeyedTurns<string>()
  /** The identities whose profile was asked to follow their email, in order. */
  const followed: IdentityId[] = []
  const steps: string[] = []
  const { organisations, departure, databases } = organisationsOver(
    options.organisationsDirectory?.(opened.local) ?? opened.local,
    (code) => failures.push(code),
  )
  // The lookup the gateway wires, over the directory and the organisations' databases; its lines
  // join the failures by their codes.
  const realLanguage = new InvitedLanguage({
    directory: options.languageReads?.(opened.local) ?? opened.local,
    databases,
    clock: options.budgetOnGatewayClock === true ? opened.clock : manualClock(),
    log: { warn: (fields) => failures.push(fields.code) },
    budgetMs: STARTING_LANGUAGE_BUDGET_MS,
  })
  const teardown = new AccountTeardown(opened.local)
  /** The registry's closes, each kept in `closes` and in `steps` before it is made. */
  const connections: Pick<ConnectionRegistry, 'close' | 'mark' | 'closeEnded'> = {
    close: (identity, device, code) => {
      closes.push([identity, device, code])
      steps.push(`sockets closed ${code}`)

      return registry.close(identity, device, code)
    },
    mark: () => registry.mark(),
    closeEnded: (identity, mark, sessions, code) => {
      closes.push([identity, sessions, code])
      steps.push(`sockets closed ${code}`)

      return registry.closeEnded(identity, mark, sessions, code)
    },
  }
  /** What the mount answers with; the console's routes of a spec answer over the same. */
  const deps: AuthMountDeps = {
    auth:
      options.handler === undefined
        ? opened.auth
        : { handler: options.handler(opened.auth.handler) },
    sessions: {
      verificationOf: (token) => sessions.verificationOf(token),
      identityOf: (email) => sessions.identityOf(email),
      signedIn: (signed) =>
        options.readbackFails === true
          ? errAsync(dataError('data:QUERY_FAILED', READBACK_FAILURE))
          : sessions.signedIn(signed),
      read: (token) => sessions.read(token),
      signOut: (token) =>
        options.signOutFails === true
          ? errAsync(dataError('data:QUERY_FAILED', 'the session could not be ended'))
          : sessions.signOut(token),
      revokeAll: (identity) => {
        steps.push('sessions ended')

        return sessions.revokeAll(identity)
      },
      admit: (identity, token, signOutOldest) => {
        const admit = () => sessions.admit(identity, token, signOutOldest)

        return options.admission === undefined ? admit() : options.admission(admit)
      },
      judge: (identity, device) => sessions.judge(identity, device),
      admitVerified: (identity, token) => sessions.admitVerified(identity, token),
    },
    ...accounts,
    // The challenges and the second factor reach the directory as the instance does: a test holds
    // their reads by the same hook.
    challenges: twoFactorChallenges(opened.auth, opened.directory),
    twoFactor: new TwoFactorRows(opened.directory),
    passkeys: new PasskeyRows(opened.directory),
    passkeyChallenges: passkeyChallenges(opened.auth),
    publicUrl: ORIGIN,
    deletions: accounts.accountDeletions,
    departure: {
      blocked: (identity) => departure.blocked(identity),
      leave: (identity, departureSteps) => {
        steps.push('departure')

        return departure.leave(identity, departureSteps)
      },
    },
    teardown: {
      addressee: (identity) => teardown.addressee(identity),
      remove: (identity, notice) => {
        steps.push('rows removed')

        return teardown.remove(identity, notice)
      },
    },
    profiles: {
      queue: (identity) => {
        followed.push(identity)
      },
    },
    limits: new RequestLimits({ clock: opened.clock }),
    connections,
    clock: opened.clock,
    accounts: turns,
    startingLanguage: options.startingLanguage?.(realLanguage) ?? realLanguage,
  }
  const route = authHandler(deps)
  /** Ann's identity, once she signed up. */
  const annsId = async (): Promise<IdentityId> => {
    const identity = (await sessions.identityOf(ANN))._unsafeUnwrap()

    if (identity === undefined) {
      throw new Error('the account has not signed up')
    }

    return identity
  }

  return {
    ...opened,
    ...accounts,
    sessions,
    registry,
    connections,
    failures,
    closes,
    route,
    deps,
    annsId,
    turns,
    followed,
    organisations,
    teardown,
    steps,
    /**
     * The ready organisation `key` invited `email` just now, its default language `locale` (none
     * when left out).
     */
    invitedTo: (invitation: Parameters<typeof invitedTo>[1]) =>
      invitedTo({ directory: opened.local, databases, clock: opened.clock }, invitation),
    /** The language stored on the identity of `email`, once it signed up. */
    localeOf: async (email: string): Promise<unknown> => {
      const [locale] = await opened.local.db.query<[unknown]>(identityLocaleStatement, {
        email: email.toLowerCase(),
      })

      return locale
    },
  }
}

/**
 * Signs `email` up (Ann, on `laptop`), which signs nothing in and mails the account its link, and
 * answers the token of that link: the account stays unverified until a test opens it.
 */
export async function annsLink(outbox: Outbox, email = ANN): Promise<string> {
  const auth = INSTANCES.get(outbox)

  if (auth === undefined) {
    throw new Error('the outbox is not of a mount the fixture opened')
  }

  const seen = (await outbox.to(email)).length

  await auth.api.signUpEmail({
    body: { name: 'Ann', email, password: PASSWORD, locale: 'en' },
    headers: deviceHeaders('laptop'),
  })

  return linkToken(await outbox.next(email, seen))
}

/** A sign-up of `email` with `password` and `name`, as the web sends it from the front's origin. */
export function signUpRequest(email: string, password = PASSWORD, name = 'Ann'): Request {
  return new Request('http://gateway.test/auth/sign-up/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ name, email, password, locale: 'en' }),
  })
}

/**
 * A sign-in of `email` with `password` from `device`, as the web sends it from the front's origin;
 * `signOutOldest` confirms a sign-in past the account's limit of devices.
 */
export function signInRequest(
  email: string,
  password: string,
  device: string,
  signOutOldest?: boolean,
): Request {
  const headers = deviceHeaders(device)

  headers.set('content-type', 'application/json')

  return new Request('http://gateway.test/auth/sign-in/email', {
    method: 'POST',
    headers,
    body: JSON.stringify(
      signOutOldest === undefined ? { email, password } : { email, password, signOutOldest },
    ),
  })
}

/**
 * A verification of a link's `token` from `device` (none names no device), as the web sends it from
 * the front's origin.
 */
export function verifyRequest(token: string, device: string | null): Request {
  const headers = device === null ? new Headers({ origin: ORIGIN }) : deviceHeaders(device)

  headers.set('content-type', 'application/json')

  return new Request('http://gateway.test/auth/verify-email', {
    method: 'POST',
    headers,
    body: JSON.stringify({ token }),
  })
}

/** A resend of the verification mail to `email`, as the web sends it from the front's origin. */
export function resendRequest(email: string): Request {
  return new Request('http://gateway.test/auth/send-verification-email', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ email }),
  })
}

/** A sync connection that records the codes it is closed with. */
export function fakeConnection(): MembershipsListener & { readonly ended: number[] } {
  const ended: number[] = []

  return {
    ended,
    memberships: () => Promise.resolve(),
    revoke: () => Promise.resolve(),
    rerole: () => Promise.resolve(),
    end: (code) => {
      ended.push(code)

      return Promise.resolve()
    },
    supersede: () => undefined,
  }
}

/**
 * A socket of `device` of `identity` in `session`, whose hello read `epoch` (the registry's epoch
 * now unless named), registered in `registry` as a hello registers it: a connection that records
 * the codes it is closed with and leaves the registry at its first close, as a real one does once
 * its socket closed. `undefined` when the registry refused it, a close of the device, of its
 * session or of its identity having landed since `epoch`.
 */
export function welcomed(
  registry: ConnectionRegistry,
  identity: IdentityId,
  device: string,
  session: DeviceSessionId,
  epoch: number = registry.epoch(),
): ReturnType<typeof fakeConnection> | undefined {
  const socket = fakeConnection()
  let remove: (() => void) | undefined
  const leaving: ReturnType<typeof fakeConnection> = {
    ...socket,
    end: async (code) => {
      await socket.end(code)
      remove?.()
    },
    supersede: () => {
      socket.supersede()
      remove?.()
    },
  }

  remove = registry.add(identity, device, session, leaving, epoch)

  return remove === undefined ? undefined : leaving
}

/** The live session `token` holds, as a hello reads it; the test fails when it holds none. */
export async function liveSession(
  sessions: Pick<AuthSessions, 'read'>,
  token: string,
): Promise<DeviceSessionId> {
  const read = await sessions.read(token)

  return read.kind === 'session' ? read.caller.session : expect.unreachable('a live session')
}

/**
 * What `run` resolves to, and everything printed meanwhile to the console or to the process's
 * output streams, as text: the printing itself is held back.
 */
export async function printedDuring<T>(
  run: () => Promise<T>,
): Promise<{ result: T; printed: string }> {
  const chunks: string[] = []
  const keep = (...args: unknown[]): void => {
    chunks.push(args.map((arg) => (typeof arg === 'string' ? arg : inspect(arg))).join(' '))
  }
  const write = (chunk: string | Uint8Array): boolean => {
    keep(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))

    return true
  }
  const spies = [
    vi.spyOn(console, 'error').mockImplementation(keep),
    vi.spyOn(console, 'warn').mockImplementation(keep),
    vi.spyOn(console, 'log').mockImplementation(keep),
    vi.spyOn(console, 'info').mockImplementation(keep),
    vi.spyOn(console, 'debug').mockImplementation(keep),
    vi.spyOn(process.stderr, 'write').mockImplementation(write),
    vi.spyOn(process.stdout, 'write').mockImplementation(write),
  ]

  try {
    return { result: await run(), printed: chunks.join('\n') }
  } finally {
    for (const spy of spies) {
      spy.mockRestore()
    }
  }
}

/** Who a request comes from: the device it names, and the session token it carries, if any. */
export interface Sender {
  readonly device: string
  readonly token?: string
}

/**
 * A POST of `body` as JSON to `path` of the mount, as the web sends it from the front's origin:
 * from `sender`'s device with its session token when it is named, from a device that names none
 * otherwise.
 */
export function postTo(path: string, body: unknown, sender?: Sender): Request {
  const headers =
    sender === undefined ? new Headers({ origin: ORIGIN }) : deviceHeaders(sender.device)

  headers.set('content-type', 'application/json')

  if (sender?.token !== undefined) {
    headers.set('authorization', `Bearer ${sender.token}`)
  }

  return new Request(`http://gateway.test${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

/** An account signed in on devices, each with a sync socket in the registry. */
export interface SignedInAccount {
  readonly identity: IdentityId
  /** The raw session token of each device, by the device's id. */
  readonly tokens: ReadonlyMap<string, string>
  /** The socket of each device, which records the codes it is closed with. */
  readonly sockets: ReadonlyMap<string, ReturnType<typeof fakeConnection>>
  /** The sender of a request from `device`, with its session token. */
  on(device: string): Sender
}

/**
 * Signs `email` up with `password`, verifies it through its mail on the first of `devices` and
 * signs it in on each other one, each device then saying hello with a socket in `registry`
 * (`welcomed`).
 */
export async function signedInOn(
  mounted: Awaited<ReturnType<typeof mountedOnRealAuth>>,
  email: string,
  devices: readonly [string, ...string[]],
  password = PASSWORD,
): Promise<SignedInAccount> {
  const [first, ...others] = devices
  const signedUp = await signUpOn(mounted.auth, email, deviceHeaders(first), { password })
  const identity = idSchemas.identity.schema.parse(signedUp.user.id)
  const tokens = new Map([[first, signedUp.token]])

  for (const device of others) {
    const signedIn = await mounted.auth.api.signInEmail({
      body: { email, password },
      headers: deviceHeaders(device),
    })

    tokens.set(device, signedIn.token)
  }

  const sockets = new Map<string, ReturnType<typeof fakeConnection>>()

  for (const [device, token] of tokens) {
    const session = await liveSession(mounted.sessions, token)

    sockets.set(
      device,
      welcomed(mounted.registry, identity, device, session) ??
        expect.unreachable('a socket welcomed'),
    )
  }

  return {
    identity,
    tokens,
    sockets,
    on: (device) => {
      const token = tokens.get(device)

      return token === undefined ? { device } : { device, token }
    },
  }
}

/** How long a test waits for work that hashes a password to reach its floor, on a busy host. */
export const ARGON2_WAIT = { timeout: 10_000 }

/**
 * The answer of a request held back by a floor of `floorMs`: once the floor's timer is scheduled
 * on `clock`, the clock is moved past it.
 */
export async function pastFloor(
  clock: ManualClock,
  answer: Promise<Response | undefined>,
  floorMs: number,
): Promise<Response | undefined> {
  await vi.waitFor(() => expect(clock.pending()).toBeGreaterThan(0), ARGON2_WAIT)
  await clock.advance(floorMs)

  return answer
}

/**
 * Holds `key`'s turn on `turns` until the answer is called: work asked under that key from then
 * on waits behind it. Resolves once the turn is held.
 */
export async function holdTurn(turns: KeyedTurns<string>, key: string): Promise<() => void> {
  let release = (): void => {}
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  let held = (): void => {}
  const holding = new Promise<void>((resolve) => {
    held = resolve
  })

  void turns.run(key, () => {
    held()

    return released
  })
  await holding

  return release
}

/** How many turns of a key `turns` was asked for from now on, by key. */
export function turnsAsked(turns: KeyedTurns<string>): (key: string) => number {
  const run = vi.spyOn(turns, 'run')

  onTestFinished(() => {
    run.mockRestore()
  })

  return (key) => run.mock.calls.filter(([asked]) => asked === key).length
}

/** A query a test holds until it releases it, once it was asked. */
export interface HeldQuery {
  /** Whether the query was asked and waits. */
  paused(): boolean
  release(): void
}

/** Better Auth's adapter writes a session with an insert into its table. */
export const isSessionInsert = (text: string): boolean =>
  text.startsWith('INSERT') && text.includes('`device_session`')

/** The admission of a sign-in against the account's limit of devices, and its re-check of a ban. */
export const isAdmission = (text: string): boolean => text === sessionsAdmitStatement

/** The admission of a verification's session, and its re-check of a ban. */
export const isVerifiedAdmission = (text: string): boolean =>
  text === sessionsAdmitVerifiedStatement

/** Better Auth's adapter reads a session by its token from its table, as at a session's read. */
export const isSessionLookup = (text: string): boolean =>
  text.startsWith('SELECT') && text.includes('FROM `device_session`')

/** The gateway's read of the account a two-factor challenge belongs to. */
export const isChallengeLookup = (text: string): boolean => text === challengeOwnerStatement

/** The gateway's end of a two-factor challenge: its rows deleted. */
export const isChallengeEnd = (text: string): boolean => text === challengeEndStatement

/** Better Auth's adapter writes a row of `verification`, as a password step writes its challenge. */
export const isVerificationInsert = (text: string): boolean =>
  text.startsWith('INSERT') && text.includes('`verification`')

/**
 * Better Auth's adapter takes a backup code out of an account's codes: its compare-and-set of the
 * two-factor row, once the code was checked, an update of the one row its subquery selects.
 */
export const isBackupCodeSpend = (text: string): boolean =>
  text.startsWith('UPDATE') && text.includes('`two_factor`') && text.includes('LIMIT 1)')

/** Better Auth's adapter looks an account up by its email in its table. */
export const isAccountLookup = (text: string): boolean =>
  text.startsWith('SELECT') && text.includes('FROM `identity`') && text.includes('email')

/**
 * A directory for `openAuth` whose queries a test may hold: `hold(matches)` makes the next query
 * `matches` takes, from then on, wait until the hold is released.
 */
export function heldQueries() {
  const holds: Array<{
    readonly matches: (text: string) => boolean
    taken: boolean
    readonly released: Promise<void>
    asked: boolean
  }> = []

  return {
    directory: (local: LocalDb) =>
      interceptQueries(local, (text) => {
        const hold = holds.find((each) => !each.taken && each.matches(text))

        if (hold === undefined) {
          return undefined
        }

        hold.taken = true
        hold.asked = true

        return hold.released
      }),
    hold: (matches: (text: string) => boolean): HeldQuery => {
      let release = (): void => {}
      const released = new Promise<void>((resolve) => {
        release = resolve
      })
      const hold = { matches, taken: false, released, asked: false }

      holds.push(hold)

      return { paused: () => hold.asked, release: () => release() }
    },
  }
}
