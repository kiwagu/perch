/**
 * The console's use cases over one real Better Auth on an embedded directory, for the specs of an
 * operator's actions on accounts: their ports are the very sessions, turns, limits, mails,
 * organisations and sockets the auth mount answers over (`mountedOnRealAuth`'s `deps`), so an
 * operator's action and the account's own requests meet as they do in the gateway. A profile's
 * name is written through a real region hub over the directory. The specs call each use case
 * directly, with the operator as its asker.
 */

import type { Result } from 'neverthrow'

import type { DataError } from '@workspace/data'
import { type IdentityId, idSchemas } from '@workspace/ids'
import { CONTRACT_ROLES } from '@workspace/kernel'

import { accountServicesOf } from '../../auth/__fixtures__/auth-instance'
import {
  mountedOnRealAuth,
  type RealMountOptions,
  type SignedInAccount,
  signedInOn,
} from '../../auth/auth-handler/__fixtures__/mount'
import type { ConnectionRegistry } from '../../sync/connections'
import { AccountBans } from '../account-bans'
import { AccountDirectory } from '../account-directory'
import { accountSockets } from '../account-sockets'
import { AccountTwoFactors } from '../account-two-factors'
import type { ConsoleAsker, ConsolePorts } from '../application/console.port'
import type { RateLimited, RefusalCode, Refused } from '../console-refusal'
import { ProfileNames } from '../profile-names'
import { verificationResend } from '../verification-resend'

import { type SignedIn, setRole } from './operators'
import { hubOver } from './profiles'

/** The operator's email. */
export const OPERATOR = 'ops@example.test'

/** The client address an operator's call comes from, unless a test names another. */
export const OPERATOR_ADDRESS = '203.0.113.9'

/** The device the operator's console runs on. */
const CONSOLE = 'console'

/** The origin the operator's calls reach. */
const ORIGIN = 'http://gateway.test'

type Mounted = Awaited<ReturnType<typeof mountedOnRealAuth>>

/** The sync connections' part the console closes sockets through. */
type Connections = Pick<ConnectionRegistry, 'close' | 'mark' | 'closeEnded'>

export interface ConsolePortsOptions {
  /** Stands between the console and the account's rows, given what the mount removes them with. */
  readonly teardown?: (real: ConsolePorts['teardown']) => ConsolePorts['teardown']
  /** Stands between the console and Better Auth's reset mails, given the mount's own. */
  readonly passwords?: (real: ConsolePorts['passwords']) => ConsolePorts['passwords']
  /** Stands between the console and the resets of second factors, given the real ones. */
  readonly twoFactors?: (real: AccountTwoFactors) => ConsolePorts['twoFactors']
  /** Stands between the console and the sockets' closes, given the mount's own recorder. */
  readonly connections?: (real: Connections) => Connections
  /** Ports to replace whole, `sockets` among them. */
  readonly ports?: Partial<ConsolePorts>
}

/** `account`, signed in with `email`, as a call from its `device` carries it. */
export function signedInAs(account: SignedInAccount, email: string, device: string): SignedIn {
  const token = account.tokens.get(device)

  if (token === undefined) {
    throw new Error(`${email} is not signed in on ${device}`)
  }

  return { identity: account.identity, email, device, token }
}

/** The asker of a call `operator` makes from `from`, at the gateway's test origin. */
export const askerOf = (
  operator: Pick<SignedIn, 'identity'>,
  from = OPERATOR_ADDRESS,
): ConsoleAsker => ({
  operator: operator.identity,
  from,
  origin: ORIGIN,
  signal: new AbortController().signal,
})

/** What a use case answered, as a spec compares it. */
export type Outcome<T> =
  | { readonly ok: T }
  | { readonly refused: RefusalCode }
  | { readonly rateLimited: number }
  | { readonly failed: DataError['code'] }

/** `result` as a spec compares it: its value, its refusal's code, its wait, or its failure's code. */
export function outcomeOf<T>(result: Result<T, Refused | RateLimited | DataError>): Outcome<T> {
  if (result.isOk()) {
    return { ok: result.value }
  }

  const error = result.error

  if ('kind' in error) {
    return error.kind === 'refused' ? { refused: error.code } : { rateLimited: error.retryAfter }
  }

  return { failed: error.code }
}

/**
 * The console's ports over `mounted`, a mount a spec opened already, with an operator signed in
 * on its console (`operator`); `options` stand between the ports and the mount's services.
 */
export async function consolePortsOver(mounted: Mounted, options: ConsolePortsOptions = {}) {
  const { deps } = mounted
  const hub = hubOver(mounted.local, mounted.clock)
  // The mount sends no notice of a reset second factor: the console's own goes to the same outbox.
  const notices = accountServicesOf(mounted).mails
  const ports: ConsolePorts = {
    sessions: deps.sessions,
    accounts: new AccountDirectory(mounted.local),
    bans: new AccountBans({ directory: mounted.local, clock: mounted.clock }),
    twoFactors: (options.twoFactors ?? ((real) => real))(
      new AccountTwoFactors({ directory: mounted.local, clock: mounted.clock }),
    ),
    names: new ProfileNames({ directory: mounted.local, hub }),
    emailChanges: deps.emailChanges,
    passwords: options.passwords?.(deps.passwords) ?? deps.passwords,
    mails: {
      confirmEmail: (identity, email, token) => deps.mails.confirmEmail(identity, email, token),
      accountDeletedJob: (to) => deps.mails.accountDeletedJob(to),
      twoFactorRemovedJob: (identity) => {
        mounted.steps.push('two-factor-removed notice')

        return notices.twoFactorRemovedJob(identity)
      },
    },
    limits: deps.limits,
    departure: deps.departure,
    teardown: options.teardown?.(deps.teardown) ?? deps.teardown,
    sockets: accountSockets(options.connections?.(mounted.connections) ?? mounted.connections),
    turns: deps.accounts,
    resendVerification: verificationResend(deps.auth),
    ...options.ports,
  }
  const operatorAccount = await signedInOn(mounted, OPERATOR, [CONSOLE])

  await setRole(mounted, operatorAccount.identity, CONTRACT_ROLES.operator)

  const operator = signedInAs(operatorAccount, OPERATOR, CONSOLE)

  /** The identity `email` signs in to; the test fails when none does. */
  const identityOf = async (email: string): Promise<IdentityId> =>
    idSchemas.identity.schema.parse((await mounted.sessions.identityOf(email))._unsafeUnwrap())

  /** The account `identity` as the console's card reads it, or none once it is gone. */
  const card = async (identity: IdentityId) =>
    (await new AccountDirectory(mounted.local).read(identity))._unsafeUnwrap()

  return {
    ...mounted,
    limits: deps.limits,
    ports,
    hub,
    operator,
    asker: askerOf(operator),
    identityOf,
    card,
  }
}

/** A mount opened with `options` and the console's ports over it (`consolePortsOver`). */
export async function consolePortsOnMount(options: RealMountOptions & ConsolePortsOptions = {}) {
  const { teardown, passwords, twoFactors, connections, ports, ...mountOptions } = options

  return consolePortsOver(await mountedOnRealAuth(mountOptions), {
    ...(teardown === undefined ? {} : { teardown }),
    ...(passwords === undefined ? {} : { passwords }),
    ...(twoFactors === undefined ? {} : { twoFactors }),
    ...(connections === undefined ? {} : { connections }),
    ...(ports === undefined ? {} : { ports }),
  })
}

/** What `consolePortsOnMount` opened. */
export type ConsolePortsMount = Awaited<ReturnType<typeof consolePortsOver>>
