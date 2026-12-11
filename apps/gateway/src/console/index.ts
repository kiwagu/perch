/**
 * The platform operators' console: the accounts of the platform as operators read them, their
 * bans, the resets of their second factors, the names operators give their profiles, the
 * operator's actions as procedures, and the driven adapters the server builds their ports with.
 */

export {
  AccountBans,
  type AccountBansOptions,
  type BanOutcome,
  type UnbanOutcome,
} from './account-bans'
export {
  type AccountCard,
  AccountDirectory,
  type AccountOrganisation,
  type AccountPage,
  type AccountSearch,
  type ListedAccount,
} from './account-directory'
export { accountSockets } from './account-sockets'
export {
  AccountTwoFactors,
  type AccountTwoFactorsOptions,
  type ResetOutcome,
} from './account-two-factors'
export type { ConsolePorts } from './application/console.port'
export { consoleProcedures } from './console-procedures'
export { ProfileNames, type ProfileNamesOptions, type Renaming } from './profile-names'
export { verificationResend } from './verification-resend'
