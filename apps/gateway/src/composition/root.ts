/**
 * The gateway's composition root: the only module of the gateway that opens the central
 * database and the organisations' databases, and builds the services over them.
 */

import type { ResultAsync } from 'neverthrow'

import {
  type DataError,
  type Engines,
  type LocalDb,
  openLocalDb,
  tenantDatabase,
} from '@workspace/data'
import { readSchema } from '@workspace/data/schema-files'
import { replicaSchema } from '@workspace/database/replica-schema'
import { createLogger } from '@workspace/logger'
import type { Clock, ReplicaSchema } from '@workspace/replica'
import { RegionHub, type RowHub } from '@workspace/replica/server'

import { AccountDeletions, EmailChanges, ResetLinks } from '../auth/account-links'
import { AccountMails } from '../auth/account-mails'
import { AccountPasswords } from '../auth/account-passwords'
import { AccountTeardown } from '../auth/account-teardown'
import {
  type AccountDepartures,
  type PasskeyChallenges,
  passkeyChallenges,
  type TwoFactorChallenges,
  twoFactorChallenges,
} from '../auth/auth-handler'
import { type AuthInstance, createAuthInstance } from '../auth/auth-instance'
import { AuthSessions } from '../auth/auth-sessions'
import { DeviceSessions } from '../auth/device-sessions'
import { PasskeyRows } from '../auth/passkey-rows'
import { ProfileEmails } from '../auth/profile-emails'
import { accountChoicePolicy } from '../auth/second-factor-policy.account-choice'
import type { SecondFactorPolicy } from '../auth/second-factor-policy.port'
import { STARTING_LANGUAGE_BUDGET_MS, type StartingLanguage } from '../auth/starting-language.port'
import { TwoFactorRows } from '../auth/two-factor-rows'
import { DIRECTORY, FRONT_PREFIX, NAMESPACE } from '../config'
import { AccountBans, AccountDirectory, AccountTwoFactors, ProfileNames } from '../console'
import { KeyedTurns } from '../keyed-turns'
import { RequestLimits } from '../limits/request-limits'
import { MailQueue } from '../mail'
import { ConnectionRegistry } from '../sync/connections'
import { AccountDeparture } from '../tenants/account-departure'
import { InvitationMails, invitationLink, PendingInvitations } from '../tenants/invitations'
import { InvitedLanguage } from '../tenants/invited-language'
import { MembershipRows } from '../tenants/membership-rows'
import { organisationLocale } from '../tenants/organisation-locale'
import { MembershipRowAuthority, MembershipTurns, Organisations } from '../tenants/organisations'
import { regionDatabases } from '../tenants/region-databases'
import { TenantDatabases } from '../tenants/tenant-databases'

import { rowHubOf } from './row-hub'

export interface GatewayRoot {
  /**
   * Better Auth over the directory: the server hands it the sign-up, the sign-in, the
   * verification and the resend under `/auth`; the gateway reads sessions through its API.
   */
  readonly auth: AuthInstance
  /** The sessions of devices: read through Better Auth, ended by the gateway's own updates. */
  readonly sessions: AuthSessions
  /** The session rows of each identity's devices: listed, looked up by token, marked seen. */
  readonly deviceSessions: DeviceSessions
  /** The reset, the change and the check of a password, through Better Auth on the server. */
  readonly passwords: AccountPasswords
  /**
   * Better Auth's two-factor challenges: the cookie a password step's challenge comes in, the
   * account a challenge belongs to, the end of one.
   */
  readonly challenges: TwoFactorChallenges
  /**
   * The second factor of accounts in the directory, as the settings read, confirm and turn it off
   * without rotating the caller's session, and as a sign-in's code step reads it.
   */
  readonly twoFactorRows: TwoFactorRows
  /** Whether an account may turn its second factor on, and whether it must keep it on. */
  readonly secondFactorPolicy: SecondFactorPolicy
  /** The passkeys of accounts in the directory: listed, removed, their account read by credential. */
  readonly passkeyRows: PasskeyRows
  /** Better Auth's passkey challenges: the cookie a passkey ceremony's challenge comes in. */
  readonly passkeyChallenges: PasskeyChallenges
  /** The reset links Better Auth keeps: read by token, ended for an account. */
  readonly resets: ResetLinks
  /** The pending changes of accounts' emails, their links, and the change itself. */
  readonly emailChanges: EmailChanges
  /** The pending deletions of accounts, and their links. */
  readonly deletions: AccountDeletions
  /**
   * The organisations a deleted account leaves: whether it is the only admin of one with other
   * members, read from the directory's memberships (`AccountDeparture.blocked`), and its departure
   * with the steps of the deletion in the turns of the organisations' memberships
   * (`Organisations.leaveAll`).
   */
  readonly departure: AccountDepartures
  /** Whom the notice of a deleted account goes to, and the removal of the account's own rows. */
  readonly teardown: AccountTeardown
  /** The mails about an account the gateway sends itself: confirmations and notices. */
  readonly mails: AccountMails
  /** The profile's email, which follows the account's into its private region through the hub. */
  readonly profiles: ProfileEmails
  /** The platform's accounts as the operators' console reads them: a page found, one account. */
  readonly accountDirectory: AccountDirectory
  /** The bans the operators' console sets, ending the account's sessions, and lifts. */
  readonly accountBans: AccountBans
  /** The resets of accounts' second factors the operators' console makes. */
  readonly accountTwoFactors: AccountTwoFactors
  /** The name the operators' console gives an account's profile, through its private region. */
  readonly profileNames: ProfileNames
  readonly organisations: Organisations
  /** The organisations' databases, each opened on first use. */
  readonly databases: TenantDatabases
  /**
   * The region hub: it keeps private regions in the directory and each tenant region in its
   * organisation's database.
   */
  readonly hub: RegionHub
  /**
   * The row hub: it delivers each device of an organisation's member the rows of the tables read
   * by rows that the member may read, and judges the device's commands, in the organisation's
   * turn of memberships.
   */
  readonly rows: RowHub
  /** Which tables replicate, and who may write what in them. */
  readonly schema: ReplicaSchema
  /**
   * The open sync connections of each identity and device: told of every change of its
   * memberships, a removed identity's lose the organisation's region at once, and a device
   * signed out from another one is closed.
   */
  readonly connections: ConnectionRegistry
  /** The directory database. */
  readonly local: LocalDb
  /**
   * The request limits of this process: the failed sign-ins of each email, the invitations and
   * the organisations created.
   */
  readonly limits: RequestLimits
  /**
   * One account's work runs one turn at a time in this process: its sign-ups, verifications and
   * reset requests by its email in lower case, its resets and changes, and the operators' actions
   * on it, by its identity's key.
   */
  readonly accountTurns: KeyedTurns<string>
  /** The front's public origin, which the gateway's own calls of Better Auth's endpoints name. */
  readonly publicUrl: string
  /**
   * The language an account an invitation creates starts in: the inviting organisation's default,
   * read from the directory's invitations and the organisation's database within its budget.
   */
  readonly startingLanguage: StartingLanguage
  readonly clock: Clock
  /**
   * Drops the hub's regions once their work is done, closes the organisations' databases, then
   * the directory.
   */
  close(): Promise<void>
}

export interface GatewayRootOptions {
  /** Engines from `@workspace/data/engines/remote`, or embedded ones in tests. */
  readonly engines: Engines
  /**
   * The database's WebSocket endpoint: the directory's connection, opened as the gateway's
   * namespace user, which Better Auth's adapter queries through too.
   */
  readonly url: string
  /** The gateway's namespace user; an embedded database needs none. */
  readonly credentials?: { readonly username: string; readonly password: string }
  /** The secret Better Auth signs and encrypts with. */
  readonly authSecret: string
  /**
   * The front's public origin, with no trailing slash: the base of the auth routes' public URL
   * and the one origin Better Auth trusts.
   */
  readonly publicUrl: string
  readonly clock: Clock
  /** The schema of the organisations' databases and of what replicates; the generated one by default. */
  readonly schema?: GatewaySchema
}

/** What an organisation's database is defined by, and which of its tables replicate and how. */
export interface GatewaySchema {
  /** The SurrealQL that defines an organisation's database. */
  readonly tenant: string
  readonly replica: ReplicaSchema
}

export function createGatewayRoot(
  options: GatewayRootOptions,
): ResultAsync<GatewayRoot, DataError> {
  const hubLog = createLogger('region-hub')
  const tenantsLog = createLogger('tenant-databases')
  const connectionsLog = createLogger('connections')
  const authLog = createLogger('auth')
  const organisationsLog = createLogger('organisations')
  const credentials = options.credentials
    ? { credentials: { ...options.credentials, namespace: NAMESPACE } }
    : {}
  const schema = options.schema ?? { tenant: readSchema('tenant'), replica: replicaSchema }

  return openLocalDb({
    engines: options.engines,
    url: options.url,
    namespace: NAMESPACE,
    database: DIRECTORY,
    schema: readSchema('directory'),
    ...credentials,
  }).map((local): GatewayRoot => {
    const databases = new TenantDatabases({
      open: (key) =>
        openLocalDb({
          engines: options.engines,
          url: options.url,
          namespace: NAMESPACE,
          database: tenantDatabase(key),
          schema: schema.tenant,
          ...credentials,
        }),
      clock: options.clock,
      onError: (error) => tenantsLog.error({ code: error.code }, error.message),
    })
    const hub = new RegionHub({
      databases: regionDatabases(local, databases),
      schema: schema.replica,
      clock: options.clock,
      onError: (error) => hubLog.error({ code: error.code }, error.message),
    })
    // The order of the changes of memberships, which the row hub's steps take their turns in too.
    const turns = new MembershipTurns()
    const rowAuthority = new MembershipRowAuthority({ directory: local, turns })
    const rows = rowHubOf({
      directory: local,
      databases,
      authority: rowAuthority,
      schema: schema.replica,
      clock: options.clock,
    })
    // The row hub's steps a change of memberships takes, reading the organisation it holds.
    const membershipRows = new MembershipRows(rows, (tenantId) => rowAuthority.readsOf(tenantId))
    // The code and the gateway's own message, never the cause: a socket's text may hold anything.
    const connections = new ConnectionRegistry({
      onFailure: (error) => connectionsLog.error({ code: error.code }, error.message),
    })
    // A removal takes the organisation's region from the removed identity's connections before
    // anything else can fail, and a role change has them push as the new role right after the
    // directory's write; every change of memberships resolves once its devices were told, or
    // once a telling that failed is left to the re-tells (on the gateway's clock, logged as the
    // organisations' own). An invitation's link and its mail carry the same address of the front.
    const invitationLinkTo = (token: string) => invitationLink(options.publicUrl, token)
    // The mails with a link are queued for the worker as `send.email` jobs of the directory.
    const mailQueue = new MailQueue({ directory: local, clock: options.clock, log: authLog })
    const invitationMails = new InvitationMails({
      queue: mailQueue,
      directory: local,
      organisationLocale: (key) => organisationLocale(databases, key),
      link: invitationLinkTo,
    })
    const organisations = new Organisations({
      directory: local,
      databases,
      revoke: (identity, region) => connections.revoke(identity, region),
      rerole: (identity, region, role) => connections.rerole(identity, region, role),
      hub,
      turns,
      rows: membershipRows,
      invitations: {
        pending: new PendingInvitations({
          directory: local,
          secret: options.authSecret,
          clock: options.clock,
        }),
        mailer: invitationMails,
        link: invitationLinkTo,
      },
      retell: { clock: options.clock, random: Math.random, log: organisationsLog },
    })

    organisations.onChange((identity, memberships) => connections.tell(identity, memberships))

    const departure = new AccountDeparture({
      directory: local,
      databases,
      hub,
      rows: membershipRows,
    })

    // One account's work, one turn at a time: the auth mount's, the profile's email's and the
    // operators' console's.
    const accountTurns = new KeyedTurns<string>()

    // Better Auth serves its routes under the path of its public URL only, so the server hands it
    // each `/auth/<rest>` it receives at `${FRONT_PREFIX}/auth/<rest>`.
    const auth = createAuthInstance({
      local,
      secret: options.authSecret,
      baseURL: `${options.publicUrl}${FRONT_PREFIX}/auth`,
      trustedOrigins: [options.publicUrl],
      clock: options.clock,
      publicUrl: options.publicUrl,
      queue: mailQueue,
      log: authLog,
    })

    return {
      auth,
      sessions: new AuthSessions({
        auth,
        directory: local,
        clock: options.clock,
        secret: options.authSecret,
      }),
      deviceSessions: new DeviceSessions({ directory: local, clock: options.clock }),
      passwords: new AccountPasswords({ auth, directory: local, clock: options.clock }),
      challenges: twoFactorChallenges(auth, local),
      twoFactorRows: new TwoFactorRows(local),
      secondFactorPolicy: accountChoicePolicy,
      passkeyRows: new PasskeyRows(local),
      passkeyChallenges: passkeyChallenges(auth),
      resets: new ResetLinks(local),
      emailChanges: new EmailChanges({
        directory: local,
        secret: options.authSecret,
        clock: options.clock,
      }),
      deletions: new AccountDeletions({
        directory: local,
        secret: options.authSecret,
        clock: options.clock,
      }),
      departure: {
        blocked: (identity) => departure.blocked(identity),
        leave: (identity, steps) => organisations.leaveAll(identity, steps),
      },
      teardown: new AccountTeardown(local),
      mails: new AccountMails({
        queue: mailQueue,
        directory: local,
        publicUrl: options.publicUrl,
        log: authLog,
      }),
      profiles: new ProfileEmails({ directory: local, hub, log: authLog, turns: accountTurns }),
      accountDirectory: new AccountDirectory(local),
      accountBans: new AccountBans({ directory: local, clock: options.clock }),
      accountTwoFactors: new AccountTwoFactors({ directory: local, clock: options.clock }),
      profileNames: new ProfileNames({ directory: local, hub }),
      organisations,
      databases,
      hub,
      rows,
      schema: schema.replica,
      connections,
      local,
      limits: new RequestLimits({ clock: options.clock }),
      accountTurns,
      publicUrl: options.publicUrl,
      startingLanguage: new InvitedLanguage({
        directory: local,
        databases,
        clock: options.clock,
        log: authLog,
        budgetMs: STARTING_LANGUAGE_BUDGET_MS,
      }),
      clock: options.clock,
      close: async () => {
        // The re-tells stop first, the one running awaited, before anything they read or tell
        // through closes; then every mail started is read and queued in the directory before it
        // closes.
        await organisations.close()
        await mailQueue.drained()
        rows.close()
        await hub.close()
        await databases.close()
        await local.close()
      },
    }
  })
}
