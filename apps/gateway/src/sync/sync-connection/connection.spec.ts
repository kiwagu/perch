import { errAsync, ok, okAsync, ResultAsync } from 'neverthrow'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  type DataError,
  dataError,
  type LocalDb,
  openLocalDb,
  tenantDatabase,
} from '@workspace/data'
import { nodeEngines } from '@workspace/data/engines/node'
import { interceptQueries, readSchema } from '@workspace/data/testing'
import { replicaSchema } from '@workspace/database/replica-schema'
import { type IdentityId, idSchemas, noteIdFactory, profileIdFactory } from '@workspace/ids'
import { CONTRACT_ROLES } from '@workspace/kernel'
import { createLogger } from '@workspace/logger'
import { RegionDoc } from '@workspace/replica'
import {
  CLOSE,
  type ClientMessage,
  clientMessage,
  decodeMessage,
  encodeMessage,
  MAX_PUSH_UPDATES,
  PROTOCOL_VERSION,
  type ServerMessage,
  serverMessage,
  type TenantRole,
} from '@workspace/replica/protocol'
import { RegionHub, singleDatabase } from '@workspace/replica/server'
import { manualClock } from '@workspace/replica/testing'
import { z } from '@workspace/zod'

import { ban } from '../../auth/__fixtures__/account-ban'
import {
  AUTH_SECRET,
  accountServicesOf,
  betterAuthToken,
  deviceHeaders,
  openAuth,
  signUpOn,
} from '../../auth/__fixtures__/auth-instance'
import endWithStatement from '../../auth/__fixtures__/device-session-end-with.surql'
import identityRoleSetStatement from '../../auth/__fixtures__/identity-role-set.surql'
import { afterEnding, HELLO_TIMINGS } from '../../auth/__fixtures__/sign-in-window'
import { authHandler } from '../../auth/auth-handler'
import { noAccounts, ORIGIN } from '../../auth/auth-handler/__fixtures__/mount'
import { AuthSessions, type SessionRead } from '../../auth/auth-sessions'
import { deviceRoutes } from '../../auth/device.routes'
import { DeviceSessions } from '../../auth/device-sessions'
import { ProfileEmails } from '../../auth/profile-emails'
import { NAMESPACE } from '../../config'
import { KeyedTurns } from '../../keyed-turns'
import { RequestLimits } from '../../limits/request-limits'
import { linkToken } from '../../mail/__fixtures__/outbox'
import { admitted, specInvitations } from '../../tenants/__fixtures__/invitations'
import { specRetell } from '../../tenants/__fixtures__/retell'
import { Organisations } from '../../tenants/organisations'
import { regionDatabases } from '../../tenants/region-databases'
import departingMembershipsStatement from '../../tenants/surql/departing-memberships.surql'
import memberRemoveStatement from '../../tenants/surql/member-remove.surql'
import membershipRemoveStatement from '../../tenants/surql/membership-remove.surql'
import membershipSetRoleStatement from '../../tenants/surql/membership-set-role.surql'
import membershipsOfStatement from '../../tenants/surql/memberships-of.surql'
import { TenantDatabases } from '../../tenants/tenant-databases'
import { noteCreate, noteUpdate } from '../__fixtures__/note'
import { profileCreate } from '../__fixtures__/profile'
import { ConnectionRegistry } from '../connections'

import { SyncConnection } from './connection'
import type { SocketLike, SyncConnectionDeps } from './deps'
import { SUPERSEDED } from './reasons'

const ann = { email: 'ann@example.test' }

const bob = { email: 'bob@example.test' }

/** The device every test signs up on and says hello from, unless it names another. */
const DEVICE = 'device-laptop'

/** Five minutes: a device is marked seen at most this often. */
const SEEN_EVERY_MS = 5 * 60_000

/** The close code of a server that failed. */
const SERVER_ERROR = 1011

/** A socket that records what the connection sent it, decoded, and how it was closed. */
class FakeSocket implements SocketLike {
  readonly sent: ServerMessage[] = []
  readonly closes: Array<readonly [number, string]> = []

  get closedWith(): readonly [number, string] | undefined {
    return this.closes[0]
  }

  send(text: string): number {
    this.sent.push(decodeMessage(serverMessage, text)._unsafeUnwrap())

    return text.length
  }

  close(code: number, reason: string): void {
    this.closes.push([code, reason])
  }
}

/** Closes what each test opened: the hub, then the organisations' databases, then the directory. */
const cleanups: Array<() => Promise<void>> = []

/** Failures the hub or the connection reported; a test that expects one takes it. */
const reported: DataError[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }

  expect(reported.splice(0)).toEqual([])
})

function encode(message: ClientMessage): string {
  return encodeMessage(clientMessage, message)
}

/** A hello of an earlier protocol, which the encoder of this one cannot write: keys, no token. */
function helloOfProtocol(protocol: number, access: string): string {
  return JSON.stringify({ type: 'hello', protocol, access, device: DEVICE })
}

function types(messages: readonly ServerMessage[]): string[] {
  return messages.map((message) => message.type)
}

interface ConnectOptions {
  /** Replaces hub calls, to make them fail. */
  readonly hub?: Partial<SyncConnectionDeps['hub']>
  /**
   * Reads the session of a hello in place of the gateway, given the read the gateway makes: to
   * hold it, or to answer another outcome.
   */
  readonly read?: (
    token: string,
    read: (token: string) => Promise<SessionRead>,
  ) => Promise<SessionRead>
  /** Ends the session of a device that signs out over its channel; the directory ends it by default. */
  readonly signOut?: SyncConnectionDeps['sessions']['signOut']
  /** Marks a device seen in place of the directory, which answers at once by default. */
  readonly seen?: SyncConnectionDeps['devices']['seen']
}

interface GatewayOptions {
  /** Runs before each query sent to an organisation's database; it may throw to make the query fail. */
  readonly tenantQueries?: (text: string) => void | Promise<void>
  /** Runs before each query the organisations send to the directory; it may throw to make the query fail. */
  readonly directoryQueries?: (text: string) => void
  /** Holds each write of a profile's email into the region until it resolves. */
  readonly profileWrites?: Promise<void>
}

/** A line the auth module logged, with every argument it was given. */
interface AuthLogLine {
  readonly level: 'error' | 'warn'
  readonly fields: unknown
  readonly message: string
}

/**
 * The profile's email over `hub` and `turns`, writing through `hub` once `writes` resolves (at
 * once without it), and logging every line, all its arguments kept, into `lines`.
 */
function profileEmailsOver(
  local: LocalDb,
  hub: RegionHub,
  turns: KeyedTurns<string>,
  lines: AuthLogLine[],
  writes?: Promise<void>,
): ProfileEmails {
  return new ProfileEmails({
    directory: local,
    hub: {
      writeRecord: (region, write) =>
        writes === undefined
          ? hub.writeRecord(region, write)
          : ResultAsync.fromSafePromise(writes).andThen(() => hub.writeRecord(region, write)),
    },
    log: {
      error: (fields, message) => lines.push({ level: 'error', fields, message }),
      warn: (fields, message) => lines.push({ level: 'warn', fields, message }),
    },
    turns,
  })
}

/**
 * The gateway's services on a fresh embedded directory, each organisation's database on an
 * embedded engine of its own: Better Auth and the sessions it reads, organisations (their
 * re-tells on `clock`, the hub's and the connections'), a real hub
 * over both, and the registry of connections, which hears every change of memberships as the
 * composition root wires it.
 */
async function openGateway(options: GatewayOptions = {}) {
  const opened = await openAuth()
  const { local } = opened
  const clock = manualClock()
  const databases = new TenantDatabases({
    open: (key) =>
      openLocalDb({
        engines: nodeEngines(),
        url: 'mem://',
        namespace: NAMESPACE,
        database: tenantDatabase(key),
        schema: readSchema('tenant'),
      }).map((tenant) =>
        options.tenantQueries ? interceptQueries(tenant, options.tenantQueries) : tenant,
      ),
    clock: manualClock(),
    onError: (error) => reported.push(error),
  })
  const hub = new RegionHub({
    databases: regionDatabases(local, databases),
    schema: replicaSchema,
    clock,
    onError: (error) => reported.push(error),
  })

  // Sessions end on the clock of Better Auth's hooks, which lies behind the system clock.
  const sessions = new AuthSessions({
    auth: opened.auth,
    directory: local,
    clock: opened.clock,
    secret: AUTH_SECRET,
  })
  const connections = new ConnectionRegistry({ onFailure: (error) => reported.push(error) })
  const organisations = new Organisations({
    directory: options.directoryQueries ? interceptQueries(local, options.directoryQueries) : local,
    databases,
    revoke: (identity, region) => connections.revoke(identity, region),
    rerole: (identity, region, role) => connections.rerole(identity, region, role),
    hub,
    invitations: specInvitations(local),
    retell: specRetell({ clock }),
  })

  organisations.onChange((identity, memberships) => connections.tell(identity, memberships))

  // As the composition root closes: the re-tells stop first, then the hub, the organisations'
  // databases and the directory.
  cleanups.push(async () => {
    await organisations.close()
    await hub.close()
    await databases.close()
    await opened.close()
  })

  /** What the gateway logged of the auth module's work, every argument kept. */
  const authLogs: AuthLogLine[] = []
  const turns = new KeyedTurns<string>()
  const profiles = profileEmailsOver(local, hub, turns, authLogs, options.profileWrites)
  const accounts = accountServicesOf(opened)
  /** The gateway's mount of Better Auth's sign-in, over the same registry. */
  const authRoute = authHandler({
    auth: opened.auth,
    sessions,
    ...accounts,
    // No account is deleted here, and none has its second factor on.
    challenges: noAccounts.challenges,
    twoFactor: noAccounts.twoFactor,
    passkeys: noAccounts.passkeys,
    passkeyChallenges: noAccounts.passkeyChallenges,
    publicUrl: ORIGIN,
    deletions: noAccounts.deletions,
    departure: noAccounts.departure,
    teardown: noAccounts.teardown,
    profiles,
    startingLanguage: noAccounts.startingLanguage,
    limits: new RequestLimits({ clock: opened.clock }),
    connections,
    clock: opened.clock,
    accounts: turns,
  })

  return {
    clock,
    hub,
    authRoute,
    authLogs,
    profiles,
    emailChanges: accounts.emailChanges,
    turns,
    local,
    sessions,
    organisations,
    connections,
    /** Signs `email` in again on `device` through the gateway's mount: the status it answers. */
    signInAgain: async ({ email }: { readonly email: string }, device: string = DEVICE) =>
      (await signInThrough(authRoute, email, device))?.status,
    /** Signs `email` in on `device` through the gateway's mount: the token of its new session. */
    signIn: async ({ email }: { readonly email: string }, device: string) => {
      const response = await signInThrough(authRoute, email, device)

      expect(response?.status).toBe(200)

      return z.object({ token: z.string().min(1) }).parse(await response?.json()).token
    },
    /**
     * Signs `email` up and verifies it on `device` as Better Auth does, before the gateway admits
     * the session it wrote: the identity, and the raw token of that waiting session.
     */
    verifying: async ({ email }: { readonly email: string }, device: string = DEVICE) => {
      await opened.auth.api.signUpEmail({
        body: { name: 'Cleo', email, password: 'Pass-word-1' },
        headers: deviceHeaders(device),
      })

      const { headers } = await opened.auth.api.verifyEmail({
        query: { token: betterAuthToken(linkToken(await opened.outbox.next(email))) },
        headers: deviceHeaders(device),
        returnHeaders: true,
      })
      const read =
        (
          await sessions.signedIn(headers.get('set-auth-token') ?? expect.unreachable('a token'))
        )._unsafeUnwrap() ?? expect.unreachable('a session')

      return { identity: read.user.id, token: read.token }
    },
    /**
     * Signs `email` up and verifies it on `device`: the identity, and the raw token of the session
     * the verification signed in.
     */
    signUp: async ({ email }: { readonly email: string }, device: string = DEVICE) => {
      const { token, user } = await signUpOn(opened.auth, email, deviceHeaders(device))

      return {
        identity: { id: idSchemas.identity.schema.parse(user.id), email: user.email },
        token,
      }
    },
  }
}

type Gateway = Awaited<ReturnType<typeof openGateway>>

/** A sign-in of `email` on `device` through the gateway's mount `route`, as the web sends it. */
function signInThrough(
  route: ReturnType<typeof authHandler>,
  email: string,
  device: string,
): Promise<Response | undefined> {
  const headers = deviceHeaders(device)

  headers.set('content-type', 'application/json')

  return route(
    new Request('http://127.0.0.1:4000/auth/sign-in/email', {
      method: 'POST',
      headers,
      body: JSON.stringify({ email, password: 'Pass-word-1' }),
    }),
    '203.0.113.7',
  )
}

/** A connection of a device to the gateway over a fake socket; it has not said hello yet. */
function open(gateway: Gateway, options: ConnectOptions = {}) {
  const { hub, sessions } = gateway
  /** The token of each session the connection read, in order. */
  const reads: string[] = []
  /** The devices the connection marked seen, in order. */
  const seen: Array<{ readonly identity: string; readonly device: string }> = []
  const logLines: string[] = []
  /** The regions the connection left at the hub, in order. */
  const unsubscribed: string[] = []
  const socket = new FakeSocket()
  const read = (token: string) => sessions.read(token)
  const devices = new DeviceSessions({ directory: gateway.local, clock: gateway.clock })
  const connection = new SyncConnection(socket, {
    sessions: {
      read: (token) => {
        reads.push(token)

        return options.read ? options.read(token, read) : read(token)
      },
      signOut: (token) => (options.signOut ? options.signOut(token) : sessions.signOut(token)),
    },
    devices: {
      seen: (device) => {
        seen.push(device)

        return options.seen ? options.seen(device) : okAsync(undefined)
      },
      byToken: (token) => devices.byToken(token),
    },
    hub: {
      subscribe: hub.subscribe.bind(hub),
      unsubscribe: (region, subscriber) => {
        unsubscribed.push(region)
        hub.unsubscribe(region, subscriber)
      },
      changeActor: hub.changeActor.bind(hub),
      pull: hub.pull.bind(hub),
      push: hub.push.bind(hub),
      heads: hub.heads.bind(hub),
      compact: hub.compact.bind(hub),
      ...options.hub,
    },
    organisations: gateway.organisations,
    profiles: gateway.profiles,
    schema: replicaSchema,
    connections: gateway.connections,
    clock: gateway.clock,
    log: createLogger('sync', {
      level: 'info',
      format: 'json',
      destination: { write: (line) => logLines.push(line) },
    }),
    onError: (error) => reported.push(error),
  })

  return { socket, connection, reads, seen, logLines, unsubscribed }
}

/**
 * Holds the hub calls passed through it while held, as a slow hub would; `hold` answers a
 * promise that resolves once a call waits.
 */
function holding() {
  let gate: Promise<void> | undefined
  let open = () => {}
  let arrived = () => {}

  return {
    hold: (): Promise<void> => {
      gate = new Promise((resolve) => {
        open = resolve
      })

      return new Promise((resolve) => {
        arrived = resolve
      })
    },
    release: () => {
      gate = undefined
      open()
    },
    through: <T>(call: () => ResultAsync<T, DataError>): ResultAsync<T, DataError> => {
      if (!gate) {
        return call()
      }

      arrived()

      return ResultAsync.fromSafePromise(gate).andThen(call)
    },
  }
}

/**
 * A read of sessions held once it is made, before it answers; `reached` resolves once a read
 * waits, `release` lets it answer.
 */
function heldRead() {
  let reached = () => {}
  let release = () => {}
  const waiting = new Promise<void>((resolve) => {
    reached = resolve
  })
  const held = new Promise<void>((resolve) => {
    release = resolve
  })

  return {
    reached: waiting,
    release: () => release(),
    read: async (token: string, read: (token: string) => Promise<SessionRead>) => {
      const answer = await read(token)

      reached()
      await held

      return answer
    },
  }
}

/** A connection whose probes and hello wait while `heads` holds them. */
function openHolding(gateway: Gateway, heads: ReturnType<typeof holding>) {
  return open(gateway, {
    hub: { heads: (regions) => heads.through(() => gateway.hub.heads(regions)) },
  })
}

/** The update that creates a note of `author` in a device's copy of the region of Acme. */
async function acmeNote(author: string, text: string): Promise<Uint8Array<ArrayBuffer>> {
  return (
    await noteCreate(RegionDoc.inMemory('tenant', 'tenant:acme'), {
      id: noteIdFactory.create(),
      author,
      text,
    })
  )._unsafeUnwrap()
}

/** Says hello from `device` with the session token a sign-up gave. */
function hello(connection: SyncConnection, token: string, device: string = DEVICE): Promise<void> {
  return connection.receive(encode({ type: 'hello', protocol: PROTOCOL_VERSION, token, device }))
}

/** A gateway where Ann has signed up, and a connection to it that has not said hello yet. */
async function connect(options: ConnectOptions = {}, gatewayOptions: GatewayOptions = {}) {
  const gateway = await openGateway(gatewayOptions)
  const signedUp = await gateway.signUp(ann)

  return {
    ...gateway,
    ...open(gateway, options),
    ann: signedUp,
    region: `identity:${signedUp.identity.id}`,
  }
}

type Connected = Awaited<ReturnType<typeof connect>>

/** A connection where Ann said hello with the session token her sign-up gave her. */
async function connectedAsAnn(options: ConnectOptions = {}, gatewayOptions: GatewayOptions = {}) {
  const fixture = await connect(options, gatewayOptions)

  await hello(fixture.connection, fixture.ann.token)

  return { ...fixture, doc: RegionDoc.inMemory('private', fixture.region) }
}

/** Bob joins Acme the way an account does: Ann invites him and he accepts the invitation. */
function joinAcme(
  gateway: Awaited<ReturnType<typeof openGateway>>,
  anns: { readonly identity: { readonly id: IdentityId } },
  bobs: { readonly identity: { readonly id: IdentityId } },
) {
  return admitted(gateway.organisations, {
    actor: anns.identity.id,
    key: 'acme',
    invitee: { id: bobs.identity.id, email: bob.email },
  })
}

/**
 * A gateway where Ann and Bob have signed up and Ann has created the organisation Acme;
 * Bob belongs to it when `bobInvited`.
 */
async function withAcme(bobInvited: boolean, options: GatewayOptions = {}) {
  const gateway = await openGateway(options)
  const anns = await gateway.signUp(ann)
  const bobs = await gateway.signUp(bob)
  const acme = (
    await gateway.organisations.create({ identity: anns.identity.id, key: 'acme', name: 'Acme' })
  )._unsafeUnwrap()

  if (bobInvited) {
    await joinAcme(gateway, anns, bobs)
  }

  return { gateway, anns, bobs, acme }
}

/** The update that creates Ann's profile in her device's document. */
async function annProfile(doc: RegionDoc, identity: string): Promise<Uint8Array<ArrayBuffer>> {
  return (
    await profileCreate(doc, {
      id: profileIdFactory.create(),
      identity,
      name: 'Ann',
      email: ann.email,
    })
  )._unsafeUnwrap()
}

describe('SyncConnection', () => {
  it('closes a socket that speaks before saying hello', async () => {
    const { socket, connection } = await connect()

    await connection.receive(encode({ type: 'probe', regions: [] }))

    expect(socket.closedWith?.[0]).toBe(CLOSE.protocol)
    expect(socket.closedWith?.[1].length).toBeGreaterThan(0)
    expect(socket.closedWith?.[1].length).toBeLessThanOrEqual(120)
    expect(socket.sent).toEqual([])
  })

  it('welcomes a device whose token reads its session: registered, marked seen, sent its region', async () => {
    const { socket, connection, ann, clock, connections, seen } = await connect()

    await clock.advance(1_000)
    await hello(connection, ann.token)

    expect(socket.sent).toEqual([
      {
        type: 'welcome',
        identity: ann.identity.id,
        regions: [{ region: `identity:${ann.identity.id}`, head: 0 }],
        memberships: [],
        roles: [],
        time: 1_000,
      },
    ])
    expect(socket.closedWith).toBeUndefined()
    expect(connections.forIdentity(ann.identity.id)).toEqual([connection])
    expect(seen).toEqual([{ identity: ann.identity.id, device: DEVICE }])
    // The hello timer is gone with the hello.
    expect(clock.pending()).toBe(0)
  })

  it("welcomes a device with its account's platform roles, read with its session at each hello", async () => {
    const gateway = await openGateway()
    const anns = await gateway.signUp(ann)
    const roleOf = async (role: string) => {
      await gateway.local.db.query(identityRoleSetStatement, { identity: anns.identity.id, role })
    }
    const welcomedRoles = async () => {
      const { socket, connection } = open(gateway)

      await hello(connection, anns.token)

      return socket.sent.flatMap((message) => (message.type === 'welcome' ? [message.roles] : []))
    }

    await roleOf(CONTRACT_ROLES.operator)
    expect(await welcomedRoles()).toEqual([[CONTRACT_ROLES.operator]])

    // Taken back: the next hello reads it so, nothing kept from the one before.
    await roleOf('user')
    expect(await welcomedRoles()).toEqual([[]])
  })

  it('welcomes a device once the mark of its hello landed, so it is seen before it hears anything', async () => {
    let reach = () => {}
    let release = () => {}
    const reached = new Promise<void>((resolve) => {
      reach = resolve
    })
    const landed = new Promise<void>((resolve) => {
      release = resolve
    })
    const { socket, connection, ann } = await connect({
      seen: () => {
        reach()

        return ResultAsync.fromSafePromise(landed)
      },
    })
    const helloed = hello(connection, ann.token)

    await reached

    // Every other step of the hello has time to run meanwhile: the welcome waits for the mark.
    const first = await Promise.race([
      helloed.then(() => 'welcomed'),
      new Promise<string>((resolve) => {
        setTimeout(() => resolve('still marking'), 200)
      }),
    ])

    expect(first).toBe('still marking')
    expect(socket.sent).toEqual([])

    release()
    await helloed

    expect(socket.sent.map((message) => message.type)).toEqual(['welcome'])
  })

  it('welcomes a device all the same when the mark of its hello failed, and logs it', async () => {
    const { socket, connection, ann, logLines } = await connect({
      seen: () => errAsync(dataError('data:QUERY_FAILED', 'the directory is away')),
    })

    await hello(connection, ann.token)

    expect(socket.sent.map((message) => message.type)).toEqual(['welcome'])
    expect(logLines.join('\n')).toContain('the device could not be marked seen')
  })

  it.each<{ readonly name: string; readonly token: (fixture: Connected) => Promise<string> }>([
    { name: 'a token nobody holds', token: async () => 'garbage' },
    {
      name: 'the token of a session that ended',
      token: async ({ sessions, ann }) => {
        ;(await sessions.signOut(ann.token))._unsafeUnwrap()

        return ann.token
      },
    },
  ])('closes 4401 a hello with $name, and registers nothing', async ({ token }) => {
    const fixture = await connect()

    await hello(fixture.connection, await token(fixture))

    expect(fixture.socket.closes).toEqual([[CLOSE.unauthorized, 'the session was not accepted']])
    expect(fixture.socket.sent).toEqual([])
    expect(fixture.connections.forIdentity(fixture.ann.identity.id)).toEqual([])
    expect(fixture.seen).toEqual([])
  })

  it('closes 4401 a hello with the token of a session a verification wrote, as a token nobody holds, until the gateway admits it, and welcomes it then', async () => {
    const gateway = await openGateway()
    const cleo = await gateway.verifying({ email: 'cleo@example.test' })
    const waiting = open(gateway)

    await hello(waiting.connection, cleo.token)

    expect(waiting.socket.closes).toEqual([[CLOSE.unauthorized, 'the session was not accepted']])
    expect(waiting.socket.sent).toEqual([])
    expect(gateway.connections.forIdentity(cleo.identity)).toEqual([])
    expect(waiting.seen).toEqual([])
    expect(
      (await gateway.sessions.admitVerified(cleo.identity, cleo.token))._unsafeUnwrap(),
    ).toEqual({ kind: 'admitted' })

    const admitted = open(gateway)

    await hello(admitted.connection, cleo.token)

    expect(admitted.socket.closes).toEqual([])
    expect(admitted.socket.sent.map((message) => message.type)).toEqual(['welcome'])
  })

  it("closes 4401 a hello under another device than its session's, and registers nothing", async () => {
    const { socket, connection, ann, connections, seen } = await connect()

    await hello(connection, ann.token, 'device-phone')

    expect(socket.closes).toEqual([[CLOSE.unauthorized, 'no session for this device']])
    expect(socket.sent).toEqual([])
    expect(connections.forIdentity(ann.identity.id)).toEqual([])
    expect(seen).toEqual([])
  })

  it.each([
    { reason: 'revoked', code: CLOSE.revoked, text: 'signed out from another device' },
    {
      reason: 'password-changed',
      code: CLOSE.passwordChanged,
      text: 'signed out because the password changed',
    },
    {
      reason: 'device-limit',
      code: CLOSE.deviceLimit,
      text: 'signed out by a sign-in past the limit of devices',
    },
    {
      reason: 'banned',
      code: CLOSE.banned,
      text: 'signed out because the account was banned',
    },
  ])(
    'closes with $code the hello of a device whose session ended as $reason while it was offline',
    async ({ reason, code, text }) => {
      const { socket, connection, ann, connections, seen, local, clock } = await connect()

      await local.db.query(endWithStatement, {
        session_token: ann.token,
        ended_at: new Date(clock.now()),
        reason,
      })
      await hello(connection, ann.token)

      expect(socket.closes).toEqual([[code, text]])
      expect(socket.sent).toEqual([])
      expect(connections.forIdentity(ann.identity.id)).toEqual([])
      expect(seen).toEqual([])
    },
  )

  it('closes 4004 the hello of a device whose account an operator banned while it was offline, and registers nothing', async () => {
    const { socket, connection, ann, connections, seen, local, clock } = await connect()

    await ban(local, ann.identity.id, new Date(clock.now()))
    await hello(connection, ann.token)

    expect(socket.closes).toEqual([[CLOSE.banned, 'signed out because the account was banned']])
    expect(socket.sent).toEqual([])
    expect(connections.forIdentity(ann.identity.id)).toEqual([])
    expect(seen).toEqual([])
  })

  it("closes 4401 a hello under another device than its ended session's, whatever ended it", async () => {
    const { socket, connection, ann, local, clock } = await connect()

    await local.db.query(endWithStatement, {
      session_token: ann.token,
      ended_at: new Date(clock.now()),
      reason: 'device-limit',
    })
    await hello(connection, ann.token, 'device-phone')

    expect(socket.closes).toEqual([[CLOSE.unauthorized, 'the session was not accepted']])
  })

  it('closes as a failed server a hello whose session could not be read, and welcomes it once it can', async () => {
    const failure = dataError('data:QUERY_FAILED', 'the session could not be read')
    const fixture = await connect({ read: async () => ({ kind: 'failed', error: failure }) })

    await hello(fixture.connection, fixture.ann.token)

    expect(fixture.socket.closes.map(([code]) => code)).toEqual([SERVER_ERROR])
    expect(types(fixture.socket.sent)).toEqual(['error'])
    expect(reported.splice(0)).toEqual([failure])
    expect(fixture.connections.forIdentity(fixture.ann.identity.id)).toEqual([])

    const retry = open(fixture)

    await hello(retry.connection, fixture.ann.token)

    expect(types(retry.socket.sent)).toEqual(['welcome'])
  })

  it("refuses a region that is not the identity's own", async () => {
    const { socket, connection } = await connectedAsAnn()

    await connection.receive(
      encode({ type: 'subscribe', region: 'identity:idn_someone_else', vv: null }),
    )

    expect(socket.sent.at(-1)).toEqual(
      expect.objectContaining({ type: 'error', code: 'forbidden-region' }),
    )
    expect(socket.closedWith?.[0]).toBe(CLOSE.forbidden)
  })

  it.each<{ readonly name: string; readonly message: (own: string) => ClientMessage }>([
    {
      name: 'a pull',
      message: () => ({ type: 'pull', region: 'identity:idn_x', vv: new Uint8Array() }),
    },
    {
      name: 'a push',
      message: () => ({
        type: 'push',
        region: 'identity:idn_x',
        batch: 1,
        updates: [new Uint8Array(1)],
      }),
    },
    {
      name: 'a compaction',
      message: () => ({
        type: 'compact',
        region: 'identity:idn_x',
        covers: 0,
        snapshot: new Uint8Array(1),
      }),
    },
    { name: 'a probe', message: (own) => ({ type: 'probe', regions: [own, 'identity:idn_x'] }) },
  ])("refuses $name naming a region that is not the identity's own", async ({ message }) => {
    const { socket, connection, region } = await connectedAsAnn()

    await connection.receive(encode(message(region)))

    expect(types(socket.sent)).toEqual(['welcome', 'error'])
    expect(socket.closedWith?.[0]).toBe(CLOSE.forbidden)
  })

  it('subscribes, accepts a push and answers a probe', async () => {
    const { socket, connection, region, doc, ann } = await connectedAsAnn()

    await connection.receive(encode({ type: 'subscribe', region, vv: null }))
    await connection.receive(
      encode({ type: 'push', region, batch: 1, updates: [await annProfile(doc, ann.identity.id)] }),
    )
    await connection.receive(encode({ type: 'probe', regions: [region] }))

    expect(types(socket.sent)).toEqual(['welcome', 'updates', 'ack', 'heads'])
    expect(socket.sent[2]).toEqual(expect.objectContaining({ type: 'ack', batch: 1, head: 1 }))
    expect(socket.sent[3]).toEqual({ type: 'heads', regions: [{ region, head: 1 }], time: 0 })
    expect(socket.closedWith).toBeUndefined()
  })

  it('signs the device out over its channel: its session ended, its regions left, closed with 4000', async () => {
    const { socket, connection, ann, region, hub, clock, sessions, connections, logLines } =
      await connectedAsAnn()

    await connection.receive(encode({ type: 'subscribe', region, vv: null }))
    await connection.receive(encode({ type: 'sign-out', scope: 'device' }))

    expect(socket.closes).toEqual([[CLOSE.signedOut, 'signed out']])
    expect(connections.forIdentity(ann.identity.id)).toEqual([])
    // The session the hello came with ended: its token reads none from now on.
    expect(await sessions.read(ann.token)).toEqual({ kind: 'none' })
    expect(logLines).toEqual([])

    // Nobody subscribes to the region any more, so it unloads after the idle time.
    expect(hub.loadedRegions()).toBe(1)
    await clock.advance(60_000)
    expect(hub.loadedRegions()).toBe(0)
  })

  it('refuses the registration of a hello of the device that read its session before a sign-out over its channel ended it', async () => {
    const held = heldRead()
    const fixture = await connectedAsAnn()
    const racing = open(fixture, { read: held.read })
    const helloed = hello(racing.connection, fixture.ann.token)

    // The racing hello read a live session and waits; the welcomed socket signs out meanwhile.
    await held.reached
    await fixture.connection.receive(encode({ type: 'sign-out', scope: 'device' }))
    held.release()
    await helloed

    expect(fixture.socket.closes).toEqual([[CLOSE.signedOut, 'signed out']])
    expect(racing.socket.closes).toEqual([[CLOSE.revoked, 'signed out from another device']])
    expect(racing.socket.sent).toEqual([])
    expect(fixture.connections.forIdentity(fixture.ann.identity.id)).toEqual([])
    expect(await fixture.sessions.read(fixture.ann.token)).toEqual({ kind: 'none' })
  })

  it('closes as a failed server, never as signed out, when the session cannot be ended', async () => {
    const { socket, connection, ann, sessions, connections, logLines } = await connectedAsAnn({
      signOut: () => errAsync(dataError('data:WRITE_FAILED', 'the directory went away')),
    })
    const epoch = connections.epoch()

    await connection.receive(encode({ type: 'sign-out', scope: 'device' }))

    expect(socket.closes).toEqual([[SERVER_ERROR, 'revoke failed']])
    // Nothing is closed through the registry: the device's next hello is welcomed as before.
    expect(connections.epoch()).toBe(epoch)
    expect(logLines.map((line) => JSON.parse(line) as unknown)).toEqual([
      expect.objectContaining({ level: 40, identity: ann.identity.id, code: 'data:WRITE_FAILED' }),
    ])
    // The session lives on: the device sends its sign-out again through the route.
    expect((await sessions.read(ann.token)).kind).toBe('session')
    expect([...logLines, ...socket.closes.map(([, reason]) => reason)].join('\n')).not.toContain(
      ann.token,
    )
  })

  it('closes a socket that never says hello with the timeout code, not as a refused session', async () => {
    const { socket, clock } = await connect()

    await clock.advance(9_999)
    expect(socket.closedWith).toBeUndefined()

    await clock.advance(1)
    expect(CLOSE.timeout).toBe(4408)
    expect(socket.closedWith?.[0]).toBe(CLOSE.timeout)
  })

  it("closes the device's older socket once a newer hello of it is welcomed, without signing it out", async () => {
    const fixture = await connectedAsAnn()
    const newer = open(fixture)

    await hello(newer.connection, fixture.ann.token)

    expect(fixture.socket.closes).toEqual([[1000, 'another connection of this device took over']])
    expect(types(newer.socket.sent)).toEqual(['welcome'])
    expect(newer.socket.closes).toEqual([])
    expect((await fixture.sessions.read(fixture.ann.token)).kind).toBe('session')
    expect(fixture.connections.forIdentity(fixture.ann.identity.id)).toEqual([newer.connection])
  })

  it('closes 4400 a hello that names no device, without reading its session', async () => {
    const { socket, connection, ann, reads } = await connect()

    // The protocol's encoder cannot write a hello without its device.
    await connection.receive(
      JSON.stringify({ type: 'hello', protocol: PROTOCOL_VERSION, token: ann.token }),
    )

    expect(socket.closedWith?.[0]).toBe(CLOSE.protocol)
    expect(socket.sent).toEqual([])
    expect(reads).toEqual([])
  })

  it('marks the device seen at its hello, then at most every five minutes', async () => {
    const { connection, seen, clock, region, ann } = await connectedAsAnn()
    const probe = () => connection.receive(encode({ type: 'probe', regions: [region] }))

    expect(seen).toEqual([{ identity: ann.identity.id, device: DEVICE }])

    await clock.advance(SEEN_EVERY_MS - 1)
    await probe()

    expect(seen).toHaveLength(1)

    await clock.advance(1)
    await probe()
    await probe()

    expect(seen).toEqual([
      { identity: ann.identity.id, device: DEVICE },
      { identity: ann.identity.id, device: DEVICE },
    ])
  })

  it('closes at once with 4001 when the device is signed out from another one, whatever it is doing', async () => {
    const gateway = await openGateway()
    const signedUp = await gateway.signUp(ann)
    const heads = holding()
    const { socket, connection } = openHolding(gateway, heads)
    const region = `identity:${signedUp.identity.id}`

    await hello(connection, signedUp.token)

    const reached = heads.hold()
    const probing = connection.receive(encode({ type: 'probe', regions: [region] }))

    await reached
    await gateway.connections.close(signedUp.identity.id, DEVICE, CLOSE.revoked)

    expect(socket.closes).toEqual([[CLOSE.revoked, 'signed out from another device']])
    expect(gateway.connections.forIdentity(signedUp.identity.id)).toEqual([])

    heads.release()
    await probing

    expect(types(socket.sent)).toEqual(['welcome'])
  })

  it('closes with 4002 a device signed out because its password changed, saying why', async () => {
    const gateway = await openGateway()
    const signedUp = await gateway.signUp(ann)
    const { socket, connection } = openHolding(gateway, holding())

    await hello(connection, signedUp.token)
    await gateway.connections.close(signedUp.identity.id, undefined, CLOSE.passwordChanged)

    expect(socket.closes).toEqual([
      [CLOSE.passwordChanged, 'signed out because the password changed'],
    ])
    expect(gateway.connections.forIdentity(signedUp.identity.id)).toEqual([])
  })

  it.each([
    [CLOSE.signedOut, 'signed out'],
    [CLOSE.revoked, 'signed out from another device'],
    [CLOSE.passwordChanged, 'signed out because the password changed'],
    [CLOSE.deviceLimit, 'signed out by a sign-in past the limit of devices'],
    [CLOSE.banned, 'signed out because the account was banned'],
    [SUPERSEDED, 'another connection of this device took over'],
  ] as const)(
    'closes a welcomed connection the registry ends with %i, saying why as its hello does',
    async (code, reason) => {
      const gateway = await openGateway()
      const signedUp = await gateway.signUp(ann)
      const { socket, connection } = openHolding(gateway, holding())

      await hello(connection, signedUp.token)
      await gateway.connections.close(signedUp.identity.id, undefined, code)

      expect(socket.closes).toEqual([[code, reason]])
      expect(gateway.connections.forIdentity(signedUp.identity.id)).toEqual([])
    },
  )

  it('closes with 4001 a device signed out while its hello is under way, before its welcome', async () => {
    const gateway = await openGateway()
    const signedUp = await gateway.signUp(ann)
    const heads = holding()
    const { socket, connection } = openHolding(gateway, heads)
    const reached = heads.hold()
    const helloed = hello(connection, signedUp.token)

    await reached
    await gateway.connections.close(signedUp.identity.id, undefined, CLOSE.revoked)

    expect(socket.closes).toEqual([[CLOSE.revoked, 'signed out from another device']])

    heads.release()
    await helloed

    expect(socket.sent).toEqual([])
  })

  it('closes 4001 a hello whose device is signed out from another one once its session was read', async () => {
    const held = heldRead()
    const { socket, connection, ann, connections, sessions, seen } = await connect({
      read: held.read,
    })
    const helloed = hello(connection, ann.token)
    const read = await sessions.read(ann.token)
    const session = read.kind === 'session' ? read.caller.session : expect.unreachable('a session')

    await held.reached
    // As the route does: the session first, then the sockets.
    ;(await sessions.revoke(ann.identity.id, session))._unsafeUnwrap()
    await connections.close(ann.identity.id, DEVICE, CLOSE.revoked)
    held.release()
    await helloed

    expect(socket.closes).toEqual([[CLOSE.revoked, 'signed out from another device']])
    expect(socket.sent).toEqual([])
    expect(connections.forIdentity(ann.identity.id)).toEqual([])
    expect(seen).toEqual([])
  })

  it('closes a hello refused at its registration with the code its ended session keeps, 4003 for the limit of devices', async () => {
    const held = heldRead()
    const { socket, connection, ann, connections, seen, local, clock } = await connect({
      read: held.read,
    })
    const helloed = hello(connection, ann.token)

    await held.reached
    // As a sign-in past the limit does: the session first, then the sockets.
    await local.db.query(endWithStatement, {
      session_token: ann.token,
      ended_at: new Date(clock.now()),
      reason: 'device-limit',
    })
    await connections.close(ann.identity.id, DEVICE, CLOSE.deviceLimit)
    held.release()
    await helloed

    expect(socket.closes).toEqual([
      [CLOSE.deviceLimit, 'signed out by a sign-in past the limit of devices'],
    ])
    expect(socket.sent).toEqual([])
    expect(connections.forIdentity(ann.identity.id)).toEqual([])
    expect(seen).toEqual([])
  })

  it('closes a welcomed socket of the device with 1000 once a new sign-in of the device is answered', async () => {
    const { socket, ann, connections, sessions, signInAgain } = await connectedAsAnn()

    expect(types(socket.sent)).toEqual(['welcome'])
    expect(await signInAgain(ann.identity)).toBe(200)

    expect(socket.closes).toEqual([[1000, 'another connection of this device took over']])
    expect(connections.forIdentity(ann.identity.id)).toEqual([])
    // The new sign-in ended the session the socket held.
    expect(await sessions.read(ann.token)).toEqual({ kind: 'none' })
  })

  it('refuses a hello holding the earlier token of its device, read before a new sign-in of the device was answered', async () => {
    const held = heldRead()
    const { socket, connection, ann, connections, signInAgain, seen } = await connect({
      read: held.read,
    })
    const helloed = hello(connection, ann.token)

    await held.reached
    expect(await signInAgain(ann.identity)).toBe(200)
    held.release()
    await helloed

    expect(socket.closes).toEqual([[CLOSE.revoked, 'signed out from another device']])
    expect(socket.sent).toEqual([])
    expect(connections.forIdentity(ann.identity.id)).toEqual([])
    expect(seen).toEqual([])
  })

  it('closes 4001 a hello whose identity is signed out everywhere once its session was read', async () => {
    const held = heldRead()
    const { socket, connection, ann, connections, sessions } = await connect({ read: held.read })
    const helloed = hello(connection, ann.token)

    await held.reached
    // As the route does: a mark, every session of the identity, then the sockets to close.
    const mark = connections.mark()
    const ended = (await sessions.revokeAll(ann.identity.id))._unsafeUnwrap()

    await connections.closeEnded(ann.identity.id, mark, ended, CLOSE.revoked)
    held.release()
    await helloed

    expect(socket.closes).toEqual([[CLOSE.revoked, 'signed out from another device']])
    expect(socket.sent).toEqual([])
    expect(connections.forIdentity(ann.identity.id)).toEqual([])
    expect(await sessions.read(ann.token)).toEqual({ kind: 'none' })
  })

  it.each(HELLO_TIMINGS)(
    'welcomes a device signed in between a sign-out everywhere and its close, its hello %s',
    async (timing) => {
      const gateway = await openGateway()
      const laptop = await gateway.signUp(ann)
      const routes = deviceRoutes(
        gateway.sessions,
        new DeviceSessions({ directory: gateway.local, clock: gateway.clock }),
        gateway.connections,
        { onFailure: (error) => reported.push(error), clock: gateway.clock },
      )
      const held = heldRead()
      const tablet = open(
        gateway,
        timing === 'registers after the close' ? { read: held.read } : {},
      )
      let helloed: Promise<void> = Promise.resolve()
      const ending = gateway.sessions.revokeAll.bind(gateway.sessions)

      vi.spyOn(gateway.sessions, 'revokeAll').mockImplementationOnce(
        afterEnding(ending, async () => {
          helloed = hello(tablet.connection, await gateway.signIn(ann, 'tablet'), 'tablet')

          // Welcomed before the close, or its session read and its registration still to come.
          await (timing === 'registered before the close' ? helloed : held.reached)
        }),
      )

      const headers = deviceHeaders(DEVICE)

      headers.set('authorization', `Bearer ${laptop.token}`)

      const signedOut = await routes(
        new Request('http://gateway.test/auth/sign-out-everywhere', { method: 'POST', headers }),
        '203.0.113.7',
      )

      expect(signedOut?.status).toBe(204)

      held.release()
      await helloed

      expect(tablet.socket.closes).toEqual([])
      expect(types(tablet.socket.sent)).toEqual(['welcome'])
      expect(gateway.connections.forIdentity(laptop.identity.id)).toHaveLength(1)
    },
  )

  it('closes on a malformed message', async () => {
    const { socket, connection } = await connectedAsAnn()

    await connection.receive('{"type":"push"')

    expect(socket.closedWith?.[0]).toBe(CLOSE.protocol)
  })

  it('closes on a message the protocol refuses, without repeating it', async () => {
    const { socket, connection, region } = await connectedAsAnn()
    const oversized = JSON.stringify({
      type: 'push',
      region,
      batch: 1,
      updates: Array.from({ length: MAX_PUSH_UPDATES + 1 }, () => 'AA=='),
    })

    await connection.receive(oversized)

    expect(socket.closedWith?.[0]).toBe(CLOSE.protocol)
    expect(socket.closedWith?.[1]).not.toContain(region)
    expect(types(socket.sent)).toEqual(['welcome'])
  })

  it('closes when the device says hello twice', async () => {
    const { socket, connection, ann } = await connectedAsAnn()

    await hello(connection, ann.token)

    expect(socket.closedWith?.[0]).toBe(CLOSE.protocol)
  })

  it('handles each message after the ones before it, a subscribe sent with the hello too', async () => {
    const { socket, connection, ann, region } = await connect()

    await Promise.all([
      hello(connection, ann.token),
      connection.receive(encode({ type: 'subscribe', region, vv: null })),
      connection.receive(encode({ type: 'probe', regions: [region] })),
    ])

    expect(types(socket.sent)).toEqual(['welcome', 'updates', 'heads'])
    expect(socket.closedWith).toBeUndefined()
  })

  it('ignores messages once the socket closed and leaves its regions', async () => {
    const { socket, connection, region, hub, clock, connections, ann } = await connectedAsAnn()

    await connection.receive(encode({ type: 'subscribe', region, vv: null }))
    expect(connections.forIdentity(ann.identity.id)).toEqual([connection])
    connection.closed()
    await connection.receive(encode({ type: 'probe', regions: [region] }))

    expect(types(socket.sent)).toEqual(['welcome', 'updates'])
    expect(socket.closedWith).toBeUndefined()
    expect(connections.forIdentity(ann.identity.id)).toEqual([])

    await clock.advance(60_000)
    expect(hub.loadedRegions()).toBe(0)
  })

  it('answers a failure it did not expect with an internal error and closes as a failed server', async () => {
    const failure = dataError('data:QUERY_FAILED', 'could not read the heads of regions')
    const { socket, connection } = await connectedAsAnn({
      hub: { heads: () => errAsync(failure) },
    })

    expect(types(socket.sent)).toEqual(['error'])
    expect(socket.sent[0]).toEqual(expect.objectContaining({ type: 'error', code: 'internal' }))
    expect(socket.closes.map(([code]) => code)).toEqual([SERVER_ERROR])
    expect(reported.splice(0)).toEqual([failure])

    await connection.receive(encode({ type: 'probe', regions: [] }))
    expect(socket.sent).toHaveLength(1)
  })

  it("welcomes a member with the private region and every ready organisation's region, and the memberships", async () => {
    const { gateway, anns, acme } = await withAcme(false)
    const { socket, connection } = open(gateway)

    await hello(connection, anns.token)

    expect(socket.sent).toEqual([
      {
        type: 'welcome',
        identity: anns.identity.id,
        regions: [
          { region: `identity:${anns.identity.id}`, head: 0 },
          { region: 'tenant:acme', head: 0 },
        ],
        memberships: [acme],
        roles: [],
        time: 0,
      },
    ])
  })

  it('welcomes a member without the region of an organisation whose database cannot be read, and logs it', async () => {
    const { gateway, anns, acme } = await withAcme(false)
    const failure = dataError('data:OPEN_FAILED', 'could not open the database of acme')
    const { socket, connection, logLines } = open(gateway, {
      hub: {
        heads: (regions) =>
          regions.includes('tenant:acme') ? errAsync(failure) : gateway.hub.heads(regions),
      },
    })

    await hello(connection, anns.token)

    // The membership stays: the device knows the organisation and leaves its region alone.
    expect(socket.sent).toEqual([
      {
        type: 'welcome',
        identity: anns.identity.id,
        regions: [{ region: `identity:${anns.identity.id}`, head: 0 }],
        memberships: [acme],
        roles: [],
        time: 0,
      },
    ])
    expect(socket.closedWith).toBeUndefined()
    expect(logLines.map((line) => JSON.parse(line) as unknown)).toEqual([
      expect.objectContaining({ level: 50, region: 'tenant:acme', code: 'data:OPEN_FAILED' }),
    ])
  })

  it('closes as a failed server a hello whose own region cannot be read, whatever the organisations', async () => {
    const { gateway, anns } = await withAcme(false)
    const failure = dataError('data:QUERY_FAILED', 'could not read the heads of regions')
    const { socket, connection } = open(gateway, {
      hub: {
        heads: (regions) =>
          regions.includes(`identity:${anns.identity.id}`)
            ? errAsync(failure)
            : gateway.hub.heads(regions),
      },
    })

    await hello(connection, anns.token)

    expect(types(socket.sent)).toEqual(['error'])
    expect(socket.closes.map(([code]) => code)).toEqual([SERVER_ERROR])
    expect(reported.splice(0)).toEqual([failure])
  })

  it('closes 4403 a subscribe to the region of an organisation the identity is not a member of', async () => {
    const { gateway, bobs } = await withAcme(false)
    const { socket, connection } = open(gateway)

    await hello(connection, bobs.token)
    await connection.receive(encode({ type: 'subscribe', region: 'tenant:acme', vv: null }))

    expect(types(socket.sent)).toEqual(['welcome', 'error'])
    expect(socket.sent[1]).toEqual(
      expect.objectContaining({ type: 'error', code: 'forbidden-region' }),
    )
    expect(socket.closedWith?.[0]).toBe(CLOSE.forbidden)
    expect(gateway.hub.loadedRegions()).toBe(0)
  })

  it('closes 4403 a push into a region the device is not welcomed to', async () => {
    const { gateway, bobs } = await withAcme(false)
    const { socket, connection } = open(gateway)
    const note = (
      await noteCreate(RegionDoc.inMemory('tenant', 'tenant:acme'), {
        id: noteIdFactory.create(),
        author: bobs.identity.id,
        text: 'hello',
      })
    )._unsafeUnwrap()

    await hello(connection, bobs.token)
    await connection.receive(
      encode({ type: 'push', region: 'tenant:acme', batch: 1, updates: [note] }),
    )

    expect(types(socket.sent)).toEqual(['welcome', 'error'])
    expect(socket.closedWith?.[0]).toBe(CLOSE.forbidden)
    expect(gateway.hub.loadedRegions()).toBe(0)
  })

  it("checks a member's push against its role: editing another member's note is rejected as forbidden-action, the admin's edit is acknowledged", async () => {
    const { gateway, anns, bobs } = await withAcme(true)
    const annsDevice = open(gateway)
    const bobsDevice = open(gateway)
    const annsDoc = RegionDoc.inMemory('tenant', 'tenant:acme')
    const bobsDoc = RegionDoc.inMemory('tenant', 'tenant:acme')
    const annsId = noteIdFactory.create()
    const bobsId = noteIdFactory.create()

    for (const [device, signedUp] of [
      [annsDevice, anns],
      [bobsDevice, bobs],
    ] as const) {
      await hello(device.connection, signedUp.token)
      await device.connection.receive(
        encode({ type: 'subscribe', region: 'tenant:acme', vv: null }),
      )
    }

    const annsNote = (
      await noteCreate(annsDoc, { id: annsId, author: anns.identity.id, text: 'from ann' })
    )._unsafeUnwrap()
    const bobsNote = (
      await noteCreate(bobsDoc, { id: bobsId, author: bobs.identity.id, text: 'from bob' })
    )._unsafeUnwrap()

    await annsDevice.connection.receive(
      encode({ type: 'push', region: 'tenant:acme', batch: 1, updates: [annsNote] }),
    )
    await bobsDevice.connection.receive(
      encode({ type: 'push', region: 'tenant:acme', batch: 1, updates: [bobsNote] }),
    )
    annsDoc.doc.import(bobsNote)
    bobsDoc.doc.import(annsNote)

    const bobsEdit = (await noteUpdate(bobsDoc, { id: annsId, text: 'mine now' }))._unsafeUnwrap()
    const annsEdit = (
      await noteUpdate(annsDoc, { id: bobsId, text: 'edited by ann' })
    )._unsafeUnwrap()

    await bobsDevice.connection.receive(
      encode({ type: 'push', region: 'tenant:acme', batch: 2, updates: [bobsEdit] }),
    )
    await annsDevice.connection.receive(
      encode({ type: 'push', region: 'tenant:acme', batch: 2, updates: [annsEdit] }),
    )

    const answers = (sent: readonly ServerMessage[]) =>
      sent.filter((message) => message.type === 'ack' || message.type === 'reject')

    expect(answers(bobsDevice.socket.sent)).toEqual([
      expect.objectContaining({ type: 'ack', batch: 1 }),
      expect.objectContaining({
        type: 'reject',
        batch: 2,
        reason: 'forbidden-action',
        detail: `note/${annsId}:update`,
      }),
    ])
    expect(answers(annsDevice.socket.sent)).toEqual([
      expect.objectContaining({ type: 'ack', batch: 1 }),
      expect.objectContaining({ type: 'ack', batch: 2 }),
    ])
  })

  it.each([1, PROTOCOL_VERSION - 1])(
    'closes 4400 a hello of protocol %i without reading its session; the token is welcomed at this one',
    async (protocol) => {
      const fixture = await connect()

      await fixture.connection.receive(helloOfProtocol(protocol, fixture.ann.token))

      expect(fixture.socket.closes.map(([code]) => code)).toEqual([CLOSE.protocol])
      expect(fixture.socket.sent).toEqual([])
      expect(fixture.reads).toEqual([])

      const current = open(fixture)

      await hello(current.connection, fixture.ann.token)

      expect(types(current.socket.sent)).toEqual(['welcome'])
    },
  )

  it('sends memberships and leaves the region when the identity is removed', async () => {
    const { gateway, anns, bobs } = await withAcme(true)
    const annsDevice = open(gateway)
    const bobsDevice = open(gateway)

    for (const [device, signedUp] of [
      [annsDevice, anns],
      [bobsDevice, bobs],
    ] as const) {
      await hello(device.connection, signedUp.token)
      await device.connection.receive(
        encode({ type: 'subscribe', region: 'tenant:acme', vv: null }),
      )
    }

    ;(
      await gateway.organisations.remove({
        actor: anns.identity.id,
        key: 'acme',
        identity: bobs.identity.id,
      })
    )._unsafeUnwrap()
    await bobsDevice.connection.receive(
      encode({ type: 'pull', region: 'tenant:acme', vv: new Uint8Array() }),
    )

    expect(types(bobsDevice.socket.sent)).toEqual(['welcome', 'updates', 'memberships', 'error'])
    expect(bobsDevice.socket.sent[2]).toEqual({ type: 'memberships', memberships: [] })
    expect(bobsDevice.unsubscribed).toEqual(['tenant:acme'])
    expect(bobsDevice.socket.closedWith?.[0]).toBe(CLOSE.forbidden)
    // Ann's memberships did not change: her connection hears nothing and keeps the region.
    expect(types(annsDevice.socket.sent)).toEqual(['welcome', 'updates'])
    expect(annsDevice.unsubscribed).toEqual([])
  })

  it("lets go of the document of an organisation its only member's departure takes whole: one created again at once under its key starts empty", async () => {
    const { gateway, anns, bobs } = await withAcme(false)
    const annsDevice = open(gateway)

    await hello(annsDevice.connection, anns.token)
    await annsDevice.connection.receive(
      encode({ type: 'subscribe', region: 'tenant:acme', vv: null }),
    )
    await annsDevice.connection.receive(
      encode({
        type: 'push',
        region: 'tenant:acme',
        batch: 1,
        updates: [await acmeNote(anns.identity.id, 'from ann')],
      }),
    )
    expect(annsDevice.socket.sent).toContainEqual(
      expect.objectContaining({ type: 'ack', batch: 1, head: 1 }),
    )

    // Ann's account goes: her connections close first, as its deletion closes them, and the hub
    // would keep the region's document until its idle unload; then she leaves Acme, its only member.
    await gateway.connections.close(anns.identity.id, undefined, CLOSE.revoked)
    ;(await gateway.organisations.leaveAll(anns.identity.id))._unsafeUnwrap()
    ;(
      await gateway.organisations.create({ identity: bobs.identity.id, key: 'acme', name: 'Acme' })
    )._unsafeUnwrap()

    const bobsDevice = open(gateway)

    await hello(bobsDevice.connection, bobs.token)
    await bobsDevice.connection.receive(
      encode({ type: 'subscribe', region: 'tenant:acme', vv: null }),
    )

    const answer = bobsDevice.socket.sent.find(
      (message): message is Extract<ServerMessage, { type: 'updates' }> =>
        message.type === 'updates' && message.region === 'tenant:acme',
    )
    const replica = RegionDoc.inMemory('tenant', 'tenant:acme')

    replica.doc.import(answer?.bytes ?? new Uint8Array())

    expect(answer).toEqual(expect.objectContaining({ head: 0, snapshot: true }))
    expect(replica.records().keys()).toEqual([])
  })

  it('tells the removed device and leaves the region when the removal fails to delete the member row', async () => {
    let refusing = false
    const { gateway, anns, bobs } = await withAcme(true, {
      tenantQueries: (text) => {
        if (refusing && text === memberRemoveStatement) {
          throw new Error('the database refused the delete')
        }
      },
    })
    const { socket, connection, unsubscribed } = open(gateway)

    await hello(connection, bobs.token)
    await connection.receive(encode({ type: 'subscribe', region: 'tenant:acme', vv: null }))
    refusing = true

    const removal = await gateway.organisations.remove({
      actor: anns.identity.id,
      key: 'acme',
      identity: bobs.identity.id,
    })

    expect(removal._unsafeUnwrapErr().code).toBe('data:WRITE_FAILED')
    await connection.receive(encode({ type: 'pull', region: 'tenant:acme', vv: new Uint8Array() }))

    expect(types(socket.sent)).toEqual(['welcome', 'updates', 'memberships', 'error'])
    expect(socket.sent[2]).toEqual({ type: 'memberships', memberships: [] })
    expect(unsubscribed).toEqual(['tenant:acme'])
    expect(socket.closedWith?.[0]).toBe(CLOSE.forbidden)
  })

  it('sends memberships with the new organisation when the identity joins it while connected', async () => {
    const { gateway, anns, bobs, acme } = await withAcme(false)
    const { socket, connection } = open(gateway)

    await hello(connection, bobs.token)
    await joinAcme(gateway, anns, bobs)
    // The region is not subscribed on the device's behalf: the device subscribes, and now may.
    await connection.receive(encode({ type: 'subscribe', region: 'tenant:acme', vv: null }))

    expect(types(socket.sent)).toEqual(['welcome', 'memberships', 'updates'])
    expect(socket.sent[1]).toEqual({
      type: 'memberships',
      memberships: [{ tenant: acme.tenant, role: CONTRACT_ROLES.member }],
    })
    expect(socket.closedWith).toBeUndefined()
  })

  it('a removal takes effect while the connection is busy with another message', async () => {
    const { gateway, anns, bobs } = await withAcme(true)
    const heads = holding()
    const annsDevice = open(gateway)
    const bobsDevice = openHolding(gateway, heads)

    for (const [device, signedUp] of [
      [annsDevice, anns],
      [bobsDevice, bobs],
    ] as const) {
      await hello(device.connection, signedUp.token)
      await device.connection.receive(
        encode({ type: 'subscribe', region: 'tenant:acme', vv: null }),
      )
    }

    const bobsNote = await acmeNote(bobs.identity.id, 'from bob')
    const annsNote = await acmeNote(anns.identity.id, 'from ann')
    const reached = heads.hold()
    // Bob's device probes its private region; a push into Acme's waits behind the probe.
    const probing = bobsDevice.connection.receive(
      encode({ type: 'probe', regions: [`identity:${bobs.identity.id}`] }),
    )
    const pushing = bobsDevice.connection.receive(
      encode({ type: 'push', region: 'tenant:acme', batch: 1, updates: [bobsNote] }),
    )

    await reached
    ;(
      await gateway.organisations.remove({
        actor: anns.identity.id,
        key: 'acme',
        identity: bobs.identity.id,
      })
    )._unsafeUnwrap()
    // A note Ann pushes once the removal answered does not reach Bob's device.
    await annsDevice.connection.receive(
      encode({ type: 'push', region: 'tenant:acme', batch: 1, updates: [annsNote] }),
    )
    heads.release()
    await probing
    await pushing

    expect(types(bobsDevice.socket.sent)).toEqual([
      'welcome',
      'updates',
      'memberships',
      'heads',
      'error',
    ])
    expect(bobsDevice.socket.sent[4]).toEqual(
      expect.objectContaining({ type: 'error', code: 'forbidden-region' }),
    )
    expect(bobsDevice.socket.closedWith?.[0]).toBe(CLOSE.forbidden)
    expect(bobsDevice.unsubscribed).toEqual(['tenant:acme'])
    expect(types(annsDevice.socket.sent)).toEqual(['welcome', 'updates', 'ack'])
    // Bob's push queued before the removal took effect never reached the region.
    expect((await gateway.hub.heads(['tenant:acme']))._unsafeUnwrap()).toEqual([
      { region: 'tenant:acme', head: 1 },
    ])
  })

  it('memberships(next) resolves after the message was sent, while the connection is busy with another message', async () => {
    const { gateway, bobs } = await withAcme(true)
    const heads = holding()
    const { socket, connection, unsubscribed } = openHolding(gateway, heads)

    await hello(connection, bobs.token)
    await connection.receive(encode({ type: 'subscribe', region: 'tenant:acme', vv: null }))

    const reached = heads.hold()
    const probing = connection.receive(
      encode({ type: 'probe', regions: [`identity:${bobs.identity.id}`] }),
    )

    await reached
    await connection.memberships([])

    expect(types(socket.sent)).toEqual(['welcome', 'updates', 'memberships'])
    expect(socket.sent[2]).toEqual({ type: 'memberships', memberships: [] })
    expect(unsubscribed).toEqual(['tenant:acme'])

    heads.release()
    await probing

    expect(types(socket.sent)).toEqual(['welcome', 'updates', 'memberships', 'heads'])
    expect(socket.closedWith).toBeUndefined()
  })

  it('a removal whose memberships reread fails still takes the region from the live connection, answers ok, and tells the device after the delay', async () => {
    let removed = false
    const { gateway, anns, bobs } = await withAcme(true, {
      // The directory goes away for a moment once the membership is deleted.
      directoryQueries: (text) => {
        if (text === membershipRemoveStatement) {
          removed = true
        } else if (removed && text === membershipsOfStatement) {
          removed = false
          throw new Error('the directory went away for a moment')
        }
      },
    })
    const annsDevice = open(gateway)
    const bobsDevice = open(gateway)

    for (const [device, signedUp] of [
      [annsDevice, anns],
      [bobsDevice, bobs],
    ] as const) {
      await hello(device.connection, signedUp.token)
      await device.connection.receive(
        encode({ type: 'subscribe', region: 'tenant:acme', vv: null }),
      )
    }

    expect(
      await gateway.organisations.remove({
        actor: anns.identity.id,
        key: 'acme',
        identity: bobs.identity.id,
      }),
    ).toEqual(ok(undefined))

    await annsDevice.connection.receive(
      encode({
        type: 'push',
        region: 'tenant:acme',
        batch: 1,
        updates: [await acmeNote(anns.identity.id, 'from ann')],
      }),
    )

    // Not told yet (the memberships could not be read), yet out of the region: no note of Ann's.
    expect(types(bobsDevice.socket.sent)).toEqual(['welcome', 'updates'])
    expect(bobsDevice.unsubscribed).toEqual(['tenant:acme'])
    expect(types(annsDevice.socket.sent)).toEqual(['welcome', 'updates', 'ack'])

    await retold(gateway, bobsDevice)

    expect(bobsDevice.socket.sent[2]).toEqual({ type: 'memberships', memberships: [] })

    await bobsDevice.connection.receive(
      encode({ type: 'pull', region: 'tenant:acme', vv: new Uint8Array() }),
    )

    expect(types(bobsDevice.socket.sent)).toEqual(['welcome', 'updates', 'memberships', 'error'])
    expect(bobsDevice.socket.closedWith?.[0]).toBe(CLOSE.forbidden)
  })

  it('a change of memberships told during the hello applies right after the welcome', async () => {
    const { gateway, bobs } = await withAcme(true)
    const heads = holding()
    const { socket, connection } = openHolding(gateway, heads)
    const reached = heads.hold()
    const helloed = hello(connection, bobs.token)

    // The hello read the memberships, Acme among them, and waits for the heads.
    await reached
    await gateway.connections.revoke(bobs.identity.id, 'tenant:acme')

    let sentWhenTold: string[] | undefined
    const told = gateway.connections.tell(bobs.identity.id, []).then(() => {
      sentWhenTold = types(socket.sent)
    })

    heads.release()
    await helloed
    await told

    expect(sentWhenTold).toEqual(['welcome', 'memberships'])

    await connection.receive(encode({ type: 'subscribe', region: 'tenant:acme', vv: null }))

    expect(types(socket.sent)).toEqual(['welcome', 'memberships', 'error'])
    expect(socket.closedWith?.[0]).toBe(CLOSE.forbidden)
  })
})

/** The acknowledgements and rejections among what a socket was sent. */
function answersOf(sent: readonly ServerMessage[]): ServerMessage[] {
  return sent.filter((message) => message.type === 'ack' || message.type === 'reject')
}

/** Pushes `update` into the region of Acme as the device's batch `batch`. */
function pushToAcme(
  device: ReturnType<typeof open>,
  batch: number,
  update: Uint8Array<ArrayBuffer>,
) {
  return device.connection.receive(
    encode({ type: 'push', region: 'tenant:acme', batch, updates: [update] }),
  )
}

/** Subscribes the device to the region of Acme. */
function subscribeToAcme(device: ReturnType<typeof open>) {
  return device.connection.receive(encode({ type: 'subscribe', region: 'tenant:acme', vv: null }))
}

/**
 * Ann's device subscribes to Acme and pushes a note of hers. Answers the note's id and
 * `rewrite(text)`, the update by which a device that holds the note rewrites it: each is written
 * on a document of its own, so none stands on a change of another that was refused.
 */
async function annsNoteInAcme(gateway: Gateway, anns: Awaited<ReturnType<Gateway['signUp']>>) {
  const device = open(gateway)
  const id = noteIdFactory.create()
  const created = await noteCreate(RegionDoc.inMemory('tenant', 'tenant:acme'), {
    id,
    author: anns.identity.id,
    text: 'from ann',
  })

  await hello(device.connection, anns.token)
  await subscribeToAcme(device)
  await pushToAcme(device, 1, created._unsafeUnwrap())

  return {
    device,
    id,
    rewrite: async (text: string) => {
      const copy = RegionDoc.inMemory('tenant', 'tenant:acme')

      copy.doc.import(created._unsafeUnwrap())

      return (await noteUpdate(copy, { id, text }))._unsafeUnwrap()
    },
  }
}

/**
 * The directory fails the read of memberships that follows a write of a role, once `fail()`: the
 * one the change's tell makes right after its commit, and that one only.
 */
function failingTell() {
  let armed = false
  let written = false

  return {
    queries: (text: string) => {
      if (armed && text === membershipSetRoleStatement) {
        written = true
      } else if (written && text === membershipsOfStatement) {
        written = false
        throw new Error('the directory went away for a moment')
      }
    },
    fail: () => {
      armed = true
    },
  }
}

/** The `memberships` messages among what a socket was sent. */
function membershipsSent(sent: readonly ServerMessage[]): ServerMessage[] {
  return sent.filter((message) => message.type === 'memberships')
}

/** Moves the gateway's clock past the first re-tell delay, and waits for the device to be told. */
async function retold(gateway: Gateway, device: ReturnType<typeof open>): Promise<void> {
  const before = membershipsSent(device.socket.sent).length

  await gateway.clock.advance(1_200)
  await vi.waitFor(() => expect(membershipsSent(device.socket.sent)).toHaveLength(before + 1))
}

/** A query of an organisation's database held, once armed, until it is released. */
function heldQuery() {
  let armed = false
  let release = () => {}
  let reached = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const waiting = new Promise<void>((resolve) => {
    reached = resolve
  })

  return {
    reached: waiting,
    arm: () => {
      armed = true
    },
    release: () => release(),
    before: (): void | Promise<void> => {
      if (!armed) {
        return undefined
      }

      armed = false
      reached()

      return gate
    },
  }
}

describe('SyncConnection, a role change', () => {
  const member: TenantRole = CONTRACT_ROLES.member
  const admin: TenantRole = CONTRACT_ROLES.admin

  it("judges a device's next push by its new role: an admin's edit of another's note is acknowledged, a member's again refused", async () => {
    const { gateway, anns, bobs } = await withAcme(true)
    const { rewrite } = await annsNoteInAcme(gateway, anns)
    const bobsDevice = open(gateway)

    await hello(bobsDevice.connection, bobs.token)
    await subscribeToAcme(bobsDevice)
    await pushToAcme(bobsDevice, 1, await rewrite('as a member'))
    ;(
      await gateway.organisations.setRole({
        actor: anns.identity.id,
        key: 'acme',
        identity: bobs.identity.id,
        role: admin,
      })
    )._unsafeUnwrap()
    await pushToAcme(bobsDevice, 2, await rewrite('as an admin'))
    ;(
      await gateway.organisations.setRole({
        actor: anns.identity.id,
        key: 'acme',
        identity: bobs.identity.id,
        role: member,
      })
    )._unsafeUnwrap()
    await pushToAcme(bobsDevice, 3, await rewrite('a member again'))

    expect(answersOf(bobsDevice.socket.sent)).toEqual([
      expect.objectContaining({ type: 'reject', batch: 1, reason: 'forbidden-action' }),
      expect.objectContaining({ type: 'ack', batch: 2 }),
      expect.objectContaining({ type: 'reject', batch: 3, reason: 'forbidden-action' }),
    ])
    expect(bobsDevice.socket.sent.filter((message) => message.type === 'memberships')).toEqual([
      expect.objectContaining({ memberships: [expect.objectContaining({ role: admin })] }),
      expect.objectContaining({ memberships: [expect.objectContaining({ role: member })] }),
    ])
  })

  it('swaps the actor at the hub before the memberships are sent, directly and again as they are told', async () => {
    const { gateway, anns, bobs } = await withAcme(true)

    await annsNoteInAcme(gateway, anns)

    /** What the socket had been sent whenever the connection swapped the device's actor. */
    const sentWhenSwapped: string[][] = []
    const bobsDevice = open(gateway, {
      hub: {
        changeActor: (region, subscriber, actor) => {
          sentWhenSwapped.push(types(bobsDevice.socket.sent))
          gateway.hub.changeActor(region, subscriber, actor)
        },
      },
    })

    await hello(bobsDevice.connection, bobs.token)
    await subscribeToAcme(bobsDevice)
    ;(
      await gateway.organisations.setRole({
        actor: anns.identity.id,
        key: 'acme',
        identity: bobs.identity.id,
        role: admin,
      })
    )._unsafeUnwrap()

    expect(sentWhenSwapped).toEqual([
      ['welcome', 'updates'],
      ['welcome', 'updates'],
    ])
    expect(types(bobsDevice.socket.sent)).toEqual(['welcome', 'updates', 'memberships'])
  })

  it('swaps the actor of the regions it keeps whenever memberships are told, the directory saying what it says', async () => {
    const { gateway, anns, bobs, acme } = await withAcme(true)
    const { rewrite } = await annsNoteInAcme(gateway, anns)
    const bobsDevice = open(gateway)

    await hello(bobsDevice.connection, bobs.token)
    await subscribeToAcme(bobsDevice)
    await gateway.connections.tell(bobs.identity.id, [{ tenant: acme.tenant, role: admin }])
    await pushToAcme(bobsDevice, 1, await rewrite('as an admin'))
    await gateway.connections.tell(bobs.identity.id, [{ tenant: acme.tenant, role: member }])
    await pushToAcme(bobsDevice, 2, await rewrite('a member again'))

    expect(answersOf(bobsDevice.socket.sent)).toEqual([
      expect.objectContaining({ type: 'ack', batch: 1 }),
      expect.objectContaining({ type: 'reject', batch: 2, reason: 'forbidden-action' }),
    ])
  })

  it("refuses a self-demoted admin's next edit of another's note although the directory read of the telling failed: the demotion answers ok, and the device is told after the delay", async () => {
    const tell = failingTell()
    const { gateway, anns, bobs } = await withAcme(true, { directoryQueries: tell.queries })

    ;(
      await gateway.organisations.setRole({
        actor: anns.identity.id,
        key: 'acme',
        identity: bobs.identity.id,
        role: admin,
      })
    )._unsafeUnwrap()

    const { rewrite } = await annsNoteInAcme(gateway, anns)
    const bobsDevice = open(gateway)

    await hello(bobsDevice.connection, bobs.token)
    await subscribeToAcme(bobsDevice)
    await pushToAcme(bobsDevice, 1, await rewrite('as an admin'))

    tell.fail()

    expect(
      await gateway.organisations.setRole({
        actor: bobs.identity.id,
        key: 'acme',
        identity: bobs.identity.id,
        role: member,
      }),
    ).toEqual(ok(undefined))
    await pushToAcme(bobsDevice, 2, await rewrite('a member now'))

    expect(answersOf(bobsDevice.socket.sent)).toEqual([
      expect.objectContaining({ type: 'ack', batch: 1 }),
      expect.objectContaining({ type: 'reject', batch: 2, reason: 'forbidden-action' }),
    ])
    // Nothing was told yet: the device shows the memberships it was welcomed with.
    expect(types(bobsDevice.socket.sent)).not.toContain('memberships')

    await retold(gateway, bobsDevice)

    expect(membershipsSent(bobsDevice.socket.sent)).toEqual([
      expect.objectContaining({ memberships: [expect.objectContaining({ role: member })] }),
    ])
  })

  it.each([
    { from: member, to: admin, outcome: 'ack' },
    { from: admin, to: member, outcome: 'reject' },
  ] as const)(
    'a device that subscribes only after its role went from $from to $to pushes as $to although the telling failed ($outcome), and is told after the delay',
    async ({ from, to, outcome }) => {
      const tell = failingTell()
      const { gateway, anns, bobs } = await withAcme(true, { directoryQueries: tell.queries })

      if (from === admin) {
        ;(
          await gateway.organisations.setRole({
            actor: anns.identity.id,
            key: 'acme',
            identity: bobs.identity.id,
            role: admin,
          })
        )._unsafeUnwrap()
      }

      const { rewrite } = await annsNoteInAcme(gateway, anns)
      const bobsDevice = open(gateway)

      await hello(bobsDevice.connection, bobs.token)
      tell.fail()
      expect(
        await gateway.organisations.setRole({
          actor: anns.identity.id,
          key: 'acme',
          identity: bobs.identity.id,
          role: to,
        }),
      ).toEqual(ok(undefined))

      await subscribeToAcme(bobsDevice)
      await pushToAcme(bobsDevice, 1, await rewrite(`as ${to}`))

      expect(answersOf(bobsDevice.socket.sent)).toEqual([
        expect.objectContaining(
          outcome === 'ack'
            ? { type: 'ack', batch: 1 }
            : { type: 'reject', batch: 1, reason: 'forbidden-action' },
        ),
      ])
      expect(types(bobsDevice.socket.sent)).not.toContain('memberships')

      await retold(gateway, bobsDevice)

      expect(membershipsSent(bobsDevice.socket.sent)).toEqual([
        expect.objectContaining({ memberships: [expect.objectContaining({ role: to })] }),
      ])
    },
  )

  it.each([
    ['the welcome', 'welcome'],
    ["the socket's close", 'close'],
  ] as const)(
    'a retell waits for a registered hello until %s, and a departure of the identity queued behind it proceeds after',
    async (_, release) => {
      const tell = failingTell()
      const sent: string[] = []
      const { gateway, anns, bobs } = await withAcme(true, {
        directoryQueries: (text) => {
          sent.push(text)
          tell.queries(text)
        },
      })

      tell.fail()
      expect(
        await gateway.organisations.setRole({
          actor: anns.identity.id,
          key: 'acme',
          identity: bobs.identity.id,
          role: admin,
        }),
      ).toEqual(ok(undefined))

      const heads = holding()
      const bobsDevice = openHolding(gateway, heads)
      const reached = heads.hold()
      const helloed = hello(bobsDevice.connection, bobs.token)

      // The hello registered the device and read its memberships; it waits for the heads.
      await reached
      // The re-tell takes bob's turn, reads the directory and waits for the welcome; the
      // departure asks for the turn right after and waits behind it.
      await gateway.clock.advance(1_200)

      const departure = gateway.organisations.leaveAll(bobs.identity.id)

      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(sent).not.toContain(departingMembershipsStatement)

      if (release === 'close') {
        bobsDevice.connection.closed()
      }

      heads.release()
      await helloed

      expect(await departure).toEqual(ok(undefined))
      expect(sent).toContain(departingMembershipsStatement)
      expect((await gateway.organisations.membershipsOf(bobs.identity.id))._unsafeUnwrap()).toEqual(
        [],
      )

      // The re-tell told the list it read before the departure, or nothing to a closed socket.
      expect(types(bobsDevice.socket.sent)).toEqual(
        release === 'welcome' ? ['welcome', 'memberships'] : [],
      )

      if (release === 'welcome') {
        expect(membershipsSent(bobsDevice.socket.sent)).toEqual([
          expect.objectContaining({ memberships: [expect.objectContaining({ role: admin })] }),
        ])
      }
    },
  )

  it("takes effect in the order of the hello's changes: a re-judging told while the hello is under way applies right after the welcome", async () => {
    const { gateway, anns, bobs } = await withAcme(true)
    const { rewrite } = await annsNoteInAcme(gateway, anns)
    const heads = holding()
    const bobsDevice = openHolding(gateway, heads)
    const reached = heads.hold()
    const helloed = hello(bobsDevice.connection, bobs.token)

    // The hello read Bob's memberships, a member's, and waits for the heads.
    await reached
    await gateway.connections.rerole(bobs.identity.id, 'tenant:acme', admin)
    expect(bobsDevice.socket.sent).toEqual([])

    heads.release()
    await helloed
    await subscribeToAcme(bobsDevice)
    await pushToAcme(bobsDevice, 1, await rewrite('as an admin'))

    expect(types(bobsDevice.socket.sent)).toEqual(['welcome', 'updates', 'ack'])
  })

  it.each([
    ['a re-judging then a revocation', ['rerole', 'revoke']],
    ['a revocation then a re-judging', ['revoke', 'rerole']],
  ] as const)(
    '%s told while the hello is under way leave the region gone after the welcome, never recreated',
    async (_, order) => {
      const { gateway, bobs } = await withAcme(true)
      const heads = holding()
      const bobsDevice = openHolding(gateway, heads)
      const reached = heads.hold()
      const helloed = hello(bobsDevice.connection, bobs.token)

      await reached

      for (const change of order) {
        await (change === 'rerole'
          ? gateway.connections.rerole(bobs.identity.id, 'tenant:acme', admin)
          : gateway.connections.revoke(bobs.identity.id, 'tenant:acme'))
      }

      heads.release()
      await helloed
      await subscribeToAcme(bobsDevice)

      expect(types(bobsDevice.socket.sent)).toEqual(['welcome', 'error'])
      expect(bobsDevice.socket.closedWith?.[0]).toBe(CLOSE.forbidden)
    },
  )

  it.each([
    ['a re-judging then a revocation', ['rerole', 'revoke']],
    ['a revocation then a re-judging', ['revoke', 'rerole']],
  ] as const)(
    '%s while a subscription is joining leave the region gone: the device is sent nothing of it, and the region is never recreated',
    async (_, order) => {
      const query = heldQuery()
      const { gateway, bobs } = await withAcme(true, { tenantQueries: () => query.before() })
      const bobsDevice = open(gateway)

      await hello(bobsDevice.connection, bobs.token)
      query.arm()

      // The region is loaded for the subscription, which waits in the hub's queue until then.
      const subscribing = subscribeToAcme(bobsDevice)

      await query.reached

      for (const change of order) {
        await (change === 'rerole'
          ? gateway.connections.rerole(bobs.identity.id, 'tenant:acme', admin)
          : gateway.connections.revoke(bobs.identity.id, 'tenant:acme'))
      }

      query.release()
      await subscribing
      await bobsDevice.connection.receive(
        encode({ type: 'pull', region: 'tenant:acme', vv: new Uint8Array() }),
      )

      expect(types(bobsDevice.socket.sent)).toEqual(['welcome', 'error'])
      expect(bobsDevice.socket.closedWith?.[0]).toBe(CLOSE.forbidden)
      expect(bobsDevice.unsubscribed).toEqual(['tenant:acme'])
    },
  )
})

/**
 * The gateway's services again over `fixture`'s directory, as a gateway that restarted has them: a
 * hub of its own, a registry, turns and the profile's email of their own, nothing held in memory
 * from before. The hub is closed when the test finishes.
 */
function restartedOver(fixture: Connected) {
  const hub = new RegionHub({
    databases: singleDatabase(fixture.local),
    schema: replicaSchema,
    clock: fixture.clock,
    onError: (error) => reported.push(error),
  })
  const authLogs: AuthLogLine[] = []

  cleanups.push(() => hub.close())

  return {
    ...fixture,
    hub,
    authLogs,
    connections: new ConnectionRegistry({ onFailure: (error) => reported.push(error) }),
    profiles: profileEmailsOver(fixture.local, hub, new KeyedTurns<string>(), authLogs),
  }
}

/** The new email most of the following specs confirm. */
const NEW_EMAIL = 'ann.new@example.test'

/** A confirmation of the link's `token`, as a browser that signed in to nobody sends it. */
function confirmRequest(token: string): Request {
  return new Request('http://127.0.0.1:4000/auth/confirm-email', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://localhost' },
    body: JSON.stringify({ token }),
  })
}

/** Changes Ann's email to `NEW_EMAIL` through the link of a confirmation: what the gateway answered. */
async function confirmNewEmail(fixture: Connected) {
  const token = (
    await fixture.emailChanges.ask(fixture.ann.identity.id, ann.email, NEW_EMAIL)
  )._unsafeUnwrap().token

  return fixture.authRoute(confirmRequest(token), '203.0.113.7')
}

/** The head of Ann's private region at the hub. */
async function headOf(fixture: Connected): Promise<number | undefined> {
  return (await fixture.hub.heads([fixture.region]))._unsafeUnwrap()[0]?.head
}

/** Subscribes the connection to Ann's region and pushes her profile under `id`: acknowledged at head 1. */
async function withProfile(fixture: Connected & { readonly doc: RegionDoc }, id: string) {
  const { connection, region, doc } = fixture

  await connection.receive(encode({ type: 'subscribe', region, vv: null }))

  const created = (
    await profileCreate(doc, {
      id,
      identity: fixture.ann.identity.id,
      name: 'Ann',
      email: ann.email,
    })
  )._unsafeUnwrap()

  await connection.receive(encode({ type: 'push', region, batch: 1, updates: [created] }))
}

/** Takes the last `updates` a socket was sent into `doc`. */
async function takeLastUpdates(sent: readonly ServerMessage[], doc: RegionDoc): Promise<void> {
  const updates = sent.filter((message) => message.type === 'updates').at(-1)

  if (updates?.type !== 'updates') {
    expect.unreachable('updates were sent')
  }

  ;(await doc.importRemote(updates.bytes, updates.head))._unsafeUnwrap()
}

describe('SyncConnection, the email of the profile after a confirmed change', () => {
  it('sends the new email to a device subscribed to the private region', async () => {
    const fixture = await connectedAsAnn()
    const profile = profileIdFactory.create()

    await withProfile(fixture, profile)
    expect(types(fixture.socket.sent)).toEqual(['welcome', 'updates', 'ack'])
    expect((await confirmNewEmail(fixture))?.status).toBe(200)

    await vi.waitFor(() =>
      expect(types(fixture.socket.sent)).toEqual(['welcome', 'updates', 'ack', 'updates']),
    )
    await takeLastUpdates(fixture.socket.sent, fixture.doc)

    expect(fixture.doc.recordJson(`profile/${profile}`)?.['email']).toBe(NEW_EMAIL)
    expect(fixture.authLogs).toEqual([])
  })

  it('brings the new email to a device that was offline at the confirmation, at its next pull', async () => {
    const fixture = await connectedAsAnn()
    const profile = profileIdFactory.create()

    await withProfile(fixture, profile)
    // The device goes offline with the profile as it pushed it.
    fixture.connection.closed()
    expect((await confirmNewEmail(fixture))?.status).toBe(200)
    await vi.waitFor(async () => expect(await headOf(fixture)).toBe(2))

    const again = open(fixture)

    await hello(again.connection, fixture.ann.token)
    await again.connection.receive(
      encode({
        type: 'subscribe',
        region: fixture.region,
        vv: new Uint8Array(fixture.doc.doc.version().encode()),
      }),
    )
    await takeLastUpdates(again.socket.sent, fixture.doc)

    expect(fixture.doc.recordJson(`profile/${profile}`)?.['email']).toBe(NEW_EMAIL)
  })

  it('answers a confirmation of an account with no profile yet as any other, and logs only a code', async () => {
    const fixture = await connectedAsAnn()

    expect((await confirmNewEmail(fixture))?.status).toBe(200)
    await vi.waitFor(() =>
      expect(fixture.authLogs).toEqual([
        {
          level: 'warn',
          fields: { code: 'auth:PROFILE_NOT_STARTED' },
          message: 'the account has no profile to carry its new email yet',
        },
      ]),
    )
    expect(await headOf(fixture)).toBe(0)
  })

  it('answers a confirmation before the write of the profile ends, which lands once it can', async () => {
    let release = (): void => {}
    const writes = new Promise<void>((resolve) => {
      release = resolve
    })
    const fixture = await connectedAsAnn({}, { profileWrites: writes })
    const profile = profileIdFactory.create()

    await withProfile(fixture, profile)

    // The write of the profile is held: the confirmation answers all the same.
    expect((await confirmNewEmail(fixture))?.status).toBe(200)
    expect(await headOf(fixture)).toBe(1)
    expect(types(fixture.socket.sent)).toEqual(['welcome', 'updates', 'ack'])

    release()
    await vi.waitFor(() =>
      expect(types(fixture.socket.sent)).toEqual(['welcome', 'updates', 'ack', 'updates']),
    )
    await takeLastUpdates(fixture.socket.sent, fixture.doc)

    expect(fixture.doc.recordJson(`profile/${profile}`)?.['email']).toBe(NEW_EMAIL)
    expect(fixture.authLogs).toEqual([])
  })

  it('brings a confirmed email into the profile at the next hello after a restart that lost the write', async () => {
    const fixture = await connectedAsAnn()
    const profile = profileIdFactory.create()
    const identity = fixture.ann.identity.id

    await withProfile(fixture, profile)
    fixture.connection.closed()

    // The email moves, and the gateway stops before the profile's write runs.
    const token = (await fixture.emailChanges.ask(identity, ann.email, NEW_EMAIL))._unsafeUnwrap()
      .token
    const read = (await fixture.emailChanges.read(token))._unsafeUnwrap()
    const claims = read.kind === 'change' ? read.claims : expect.unreachable('a pending change')

    expect((await fixture.emailChanges.claim(claims))._unsafeUnwrap()).toBe(true)
    expect((await fixture.emailChanges.move(identity, ann.email, NEW_EMAIL))._unsafeUnwrap()).toBe(
      true,
    )
    await fixture.hub.close()

    // The gateway's services again, over the same directory, with nothing of the earlier ones.
    const restarted = restartedOver(fixture)
    const device = open(restarted)

    await hello(device.connection, fixture.ann.token)
    await vi.waitFor(async () => expect(await headOf(restarted)).toBe(2))
    await device.connection.receive(
      encode({
        type: 'subscribe',
        region: fixture.region,
        vv: new Uint8Array(fixture.doc.doc.version().encode()),
      }),
    )
    await takeLastUpdates(device.socket.sent, fixture.doc)

    expect(fixture.doc.recordJson(`profile/${profile}`)?.['email']).toBe(NEW_EMAIL)
    expect(restarted.authLogs).toEqual([])
  })

  it('brings a profile a device created with an email the account no longer has in step at the next hello', async () => {
    const fixture = await connectedAsAnn()
    const profile = profileIdFactory.create()
    const { connection, region, doc } = fixture

    await connection.receive(encode({ type: 'subscribe', region, vv: null }))

    const stale = (
      await profileCreate(doc, {
        id: profile,
        identity: fixture.ann.identity.id,
        name: 'Ann',
        email: 'ann.before@example.test',
      })
    )._unsafeUnwrap()

    await connection.receive(encode({ type: 'push', region, batch: 1, updates: [stale] }))

    // The device says hello again, as after any reconnect.
    const again = open(fixture)

    await hello(again.connection, fixture.ann.token)
    await again.connection.receive(
      encode({ type: 'subscribe', region, vv: new Uint8Array(doc.doc.version().encode()) }),
    )
    await vi.waitFor(async () => expect(await headOf(fixture)).toBe(2))
    await vi.waitFor(() => expect(types(again.socket.sent).at(-1)).toBe('updates'))
    await takeLastUpdates(again.socket.sent, doc)

    expect(doc.recordJson(`profile/${profile}`)?.['email']).toBe(ann.email)
  })

  it('writes nothing more when the profile already carries the email', async () => {
    const fixture = await connectedAsAnn()
    const profile = profileIdFactory.create()

    await withProfile(fixture, profile)
    expect((await confirmNewEmail(fixture))?.status).toBe(200)
    await vi.waitFor(async () => expect(await headOf(fixture)).toBe(2))

    await fixture.profiles.follow(fixture.ann.identity.id)
    await fixture.profiles.follow(fixture.ann.identity.id)

    expect(await headOf(fixture)).toBe(2)
    expect(types(fixture.socket.sent)).toEqual(['welcome', 'updates', 'ack', 'updates'])
    expect(fixture.authLogs).toEqual([])
  })
})
