/**
 * Where the gateway serves the platform's actions: the route of each action it serves, the actions
 * the client answers on its own, and the routes of the gateway that no action names, with why.
 */

import { challengeOf } from './platform-challenge'
import { enrolmentOf } from './platform-enrolment'
import { factorOf } from './platform-factor'
import type { Wire } from './platform-requests'

/** Where each platform action is served; the actions the client answers on its own are below. */
export const ACTION_ROUTES: Readonly<Record<string, Wire>> = {
  'sign-up': { method: 'POST', path: '/auth/sign-up/email' },
  'sign-in': { method: 'POST', path: '/auth/sign-in/email' },
  // A guest's step: the challenge and the email of a password step of the sender's account, whose
  // second factor is on, so a code reaches the check of the code.
  'confirm-sign-in': {
    method: 'POST',
    path: '/auth/confirm-sign-in',
    carries: challengeOf,
    guest: true,
  },
  'verify-email': { method: 'POST', path: '/auth/verify-email' },
  'resend-verification': { method: 'POST', path: '/auth/send-verification-email' },
  'request-password-reset': { method: 'POST', path: '/auth/request-password-reset' },
  'reset-password': { method: 'POST', path: '/auth/reset-password' },
  'change-password': { method: 'POST', path: '/auth/change-password' },
  'change-email': { method: 'POST', path: '/auth/change-email' },
  'confirm-email': { method: 'POST', path: '/auth/confirm-email' },
  'request-account-deletion': { method: 'POST', path: '/auth/request-account-deletion' },
  'delete-account': { method: 'POST', path: '/auth/delete-account' },
  'sign-out': { method: 'POST', path: '/auth/sign-out' },
  'sign-out-everywhere': { method: 'POST', path: '/auth/sign-out-everywhere' },
  'two-factor.read': { method: 'GET', path: '/two-factor' },
  'two-factor.enable': { method: 'POST', path: '/two-factor/enable' },
  // The enrolment names the key the account's enable made, so it starts the sender's second factor.
  'two-factor.confirm': { method: 'POST', path: '/two-factor/confirm', carries: enrolmentOf },
  'two-factor.disable': { method: 'POST', path: '/two-factor/disable' },
  'two-factor.renew-codes': { method: 'POST', path: '/two-factor/renew-codes' },
  'passkeys.list': { method: 'GET', path: '/passkeys' },
  'passkeys.add': { method: 'POST', path: '/passkeys' },
  'passkeys.remove': { method: 'DELETE', path: '/passkeys/:id', segments: { id: 'passkey' } },
  // A guest's step: a sign-in by passkey; its only parameter is an optional confirmation, so no
  // probe asks it (`passkey-sign-in.spec.ts` runs its whole ceremony).
  'sign-in-passkey': { method: 'POST', path: '/auth/sign-in/passkey', guest: true },
  'devices.list': { method: 'GET', path: '/devices' },
  'devices.revoke': { method: 'DELETE', path: '/devices/:id', segments: { id: 'device' } },
  'organisations.create': { method: 'POST', path: '/organisations' },
  'organisations.members': { method: 'GET', path: '/organisations/:key/members' },
  'organisations.invite': { method: 'POST', path: '/organisations/:key/invitations' },
  'organisations.invitations': { method: 'GET', path: '/organisations/:key/invitations' },
  'organisations.revoke-invitation': {
    method: 'DELETE',
    path: '/organisations/:key/invitations/:invitation',
  },
  'organisations.set-role': { method: 'PATCH', path: '/organisations/:key/members/:identity' },
  'organisations.remove': { method: 'DELETE', path: '/organisations/:key/members/:identity' },
  'invitations.read': { method: 'POST', path: '/invitations/read' },
  'invitations.mine': { method: 'GET', path: '/invitations' },
  'invitations.accept': { method: 'POST', path: '/invitations/accept' },
  'invitations.decline': { method: 'POST', path: '/invitations/decline' },
  'accounts.list': { method: 'GET', path: '/console/accounts' },
  'accounts.read': { method: 'GET', path: '/console/accounts/:id' },
  'accounts.rename': { method: 'POST', path: '/console/accounts/:id/rename' },
  'accounts.change-email': { method: 'POST', path: '/console/accounts/:id/email' },
  'accounts.ban': { method: 'POST', path: '/console/accounts/:id/ban' },
  'accounts.unban': { method: 'POST', path: '/console/accounts/:id/unban' },
  'accounts.revoke-sessions': { method: 'POST', path: '/console/accounts/:id/sign-out' },
  // The target's second factor is on, and `factor` names it as the card shows it.
  'accounts.remove-two-factor': {
    method: 'POST',
    path: '/console/accounts/:id/two-factor',
    valid: factorOf,
  },
  'accounts.send-reset': { method: 'POST', path: '/console/accounts/:id/reset' },
  'accounts.resend-verification': { method: 'POST', path: '/console/accounts/:id/verification' },
  'accounts.remove': { method: 'POST', path: '/console/accounts/:id/removal' },
}

/**
 * The code a value just inside a bound of an action's parameter is answered with where the request
 * reaches the check behind the schema, not merely an answer other than the refusal past the bound:
 * a code of the shortest or the longest length is judged a wrong code, never refused for the
 * enrolment, the challenge or the account.
 */
export const INSIDE_CODES: Readonly<Record<string, string>> = {
  'two-factor.confirm': 'invalid-code',
  'confirm-sign-in': 'invalid-code',
}

/** The actions the client answers on its own: no request of the gateway is made for them. */
export const CLIENT_ONLY: readonly string[] = [
  'theme.set',
  'reload',
  'install.prompt',
  'install.postpone',
  'organisations.select',
  'organisations.copy-invitation',
]

/** The routes the gateway serves that no platform action names, each with its reason. */
export const NO_ACTION_ROUTES: Readonly<Record<string, string>> = {
  'GET /health': 'the liveness answer of the server: no screen asks it',
  'GET /sync': "the upgrade to a device's sync connection, which the sync protocol carries",
  'GET /organisations': 'Contract gap: the memberships read has no platform action',
  'POST /passkeys/options':
    'the first half of a passkey ceremony, whose second half is the action (passkeys.add)',
  'POST /auth/passkey-options':
    'the first half of a passkey ceremony, whose second half is the action (sign-in-passkey)',
}

/** The routes the server answers itself, before any module is asked. */
export const SERVER_ROUTES = ['GET /health', 'GET /sync']
