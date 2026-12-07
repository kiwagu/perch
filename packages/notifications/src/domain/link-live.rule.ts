import type { LinkCheck, LinkState } from './link-check'

/**
 * Whether the link a queued mail to `to` carries still works at `now` (ms since the epoch), from
 * `state`, what its check read: a verification while its token is unexpired, its account still has
 * the email the mail goes to and is not verified yet; a reset while its row is still the account's
 * and unexpired (not spent, not superseded); a change of the email and a deletion while the
 * account's pending row still holds the link's `jti`, unexpired; an invitation while it still holds
 * the link's token, unexpired. A state read for another link is no proof: dead.
 */
export function linkLive(check: LinkCheck, to: string, state: LinkState, now: number): boolean {
  switch (check.link) {
    case 'verification':
      return (
        state.link === 'verification' &&
        now < check.expiresAt &&
        state.account !== undefined &&
        state.account.email === to.toLowerCase() &&
        !state.account.verified
      )
    case 'reset-password':
      return (
        state.link === 'reset-password' &&
        state.row !== undefined &&
        state.row.value === check.identity &&
        now < state.row.expiresAt
      )
    case 'confirm-email':
    case 'delete-account':
      return (
        state.link === check.link &&
        state.row !== undefined &&
        state.row.value === check.jti &&
        now < state.row.expiresAt
      )
    case 'invitation':
      return (
        state.link === 'invitation' &&
        state.invitation !== undefined &&
        state.invitation.token === check.token &&
        now < state.invitation.expiresAt
      )
  }
}
