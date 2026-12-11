/**
 * The console's actions on an account's standing (its ban, its lift, the end of every session of
 * it) over an in-memory directory, for their specs: two operators (ann and cat) and an account
 * that is none (bob) signed up, the accounts' turns in `turns`; the bans and the sockets' closes
 * recorded in order in `steps`, each close with what the directory held as it was asked. The
 * closes go through the console's own adapter (`accountSockets`) over a recording registry, so
 * their codes are the ones the gateway sends.
 */

import type { DeviceSessionId, IdentityId } from '@workspace/ids'
import { CONTRACT_ROLES } from '@workspace/kernel'

import { sessionStates } from '../../auth/__fixtures__/account-ban'
import liveDevicesStatement from '../../auth/__fixtures__/device-sessions-live.surql'
import { KeyedTurns } from '../../keyed-turns'
import { AccountBans } from '../account-bans'
import { AccountDirectory } from '../account-directory'
import { accountSockets } from '../account-sockets'
import { banAccount } from '../application/ban.policy'
import type { ConsolePorts } from '../application/console.port'
import { revokeAccountSessions } from '../application/revoke-sessions.policy'
import { unbanAccount } from '../application/unban.policy'

import { type BanState, banOf } from './ban-rows'
import { askerOf, outcomeOf } from './console-ports'
import { type ConsoleAuth, openConsoleAuth, type SignedIn, signedUp } from './operators'

/**
 * A close the console asked for, of every device of the account or of the sessions an ending
 * ended, with what the directory held of the account as it was asked.
 */
export interface SeenClose {
  readonly identity: IdentityId
  readonly device?: string
  readonly sessions?: readonly DeviceSessionId[]
  readonly code: number
  readonly account: BanState | undefined
  /** The devices of the account whose session had not ended. */
  readonly live: readonly unknown[]
}

/** The ban of `identity`, or none for an account that is gone. */
async function banOrNone(auth: ConsoleAuth, identity: IdentityId) {
  return (await new AccountDirectory(auth.local).read(identity))._unsafeUnwrap() === undefined
    ? undefined
    : banOf(auth.local, identity)
}

/** The devices of `identity` whose session has not ended. */
async function liveDevices(auth: ConsoleAuth, identity: IdentityId): Promise<unknown[]> {
  const [devices] = await auth.local.db.query<[unknown[]]>(liveDevicesStatement, { identity })

  return devices
}

/** The ending of each session of `account`, by its device: why it ended. */
export async function endingsOf(auth: ConsoleAuth, account: SignedIn) {
  return (await sessionStates(auth.local, account.identity)).map((row) => [
    row.device,
    row.ended_reason,
  ])
}

/** The actions on an account's standing, by the name the console's routes gave them. */
export type StandingAction = 'ban' | 'unban' | 'sign-out'

export interface StandingOptions {
  readonly bans?: (real: AccountBans) => Pick<AccountBans, 'ban' | 'unban'>
  readonly sessions?: (auth: ConsoleAuth) => ConsolePorts['sessions']
}

export async function standing(options: StandingOptions = {}) {
  const auth = await openConsoleAuth()
  const steps: string[] = []
  const closes: SeenClose[] = []
  const turns = new KeyedTurns<string>()
  const real = new AccountBans({ directory: auth.local, clock: auth.clock })
  const bans = options.bans?.(real) ?? real
  const seen = async (close: Omit<SeenClose, 'account' | 'live'>) => {
    steps.push(`closed ${close.code}`)
    closes.push({
      ...close,
      account: await banOrNone(auth, close.identity),
      live: await liveDevices(auth, close.identity),
    })
  }
  const ports = {
    turns,
    accounts: new AccountDirectory(auth.local),
    sessions: options.sessions?.(auth) ?? auth.sessions,
    bans: {
      ban: (identity: IdentityId, reason: string | undefined) => {
        steps.push('ban')

        return bans.ban(identity, reason).map((outcome) => {
          steps.push(`ban ${outcome}`)

          return outcome
        })
      },
      unban: (identity: IdentityId) => {
        steps.push('unban')

        return bans.unban(identity).map((outcome) => {
          steps.push(`unban ${outcome}`)

          return outcome
        })
      },
    },
    sockets: accountSockets({
      close: (identity, device, code) =>
        seen({ identity, ...(device === undefined ? {} : { device }), code }),
      mark: () => 0,
      closeEnded: (identity, _mark, sessions, code) => seen({ identity, sessions, code }),
    }),
  }
  const policies = {
    ban: banAccount(ports),
    unban: unbanAccount(ports),
    'sign-out': revokeAccountSessions(ports),
  }
  const ann = await signedUp(auth, 'ann@example.test', { role: CONTRACT_ROLES.operator })
  const cat = await signedUp(auth, 'cat@example.test', { role: CONTRACT_ROLES.operator })
  const bob = await signedUp(auth, 'bob@example.test')
  /** `action` asked of the account `id` names by `by` (ann unless named). */
  const actOn = async (
    id: string,
    action: StandingAction,
    input: { readonly reason?: string } = {},
    by: SignedIn = ann,
  ) => outcomeOf(await policies[action](askerOf(by), { id, ...input }))
  /** `action` asked of bob's account (or `target`'s) by `by` (ann unless named). */
  const act = (
    action: StandingAction,
    input: { readonly reason?: string } = {},
    target: SignedIn = bob,
    by: SignedIn = ann,
  ) => actOn(target.identity, action, input, by)

  return { auth, turns, ann, cat, bob, act, actOn, steps, closes }
}
