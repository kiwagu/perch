/** The sessions of devices: read through Better Auth, ended by the gateway's own updates. */

export {
  type SessionRevoke,
  type SignInAdmission,
  type SignInJudgment,
  type SignOutEnding,
  toEndedDevices,
  toMarkedSessions,
  type VerifiedAdmission,
} from './endings'
export type { SessionCaller, SessionRead } from './read'
export { AuthSessions, type AuthSessionsOptions } from './sessions'
export type { MailedVerification, SignedInAccount } from './verification'
