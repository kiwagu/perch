/**
 * The eleven console procedures answering fixed outputs their contract takes, for the specs of the
 * entry: what the entry does around a procedure, never what a procedure does. A spec replaces one
 * with its own (one answering an output its schema refuses, one that throws).
 */

import { identityIdFactory } from '@workspace/ids'

import type { RpcImplementer, RpcProcedures } from '../implementer'

/** An account as its card shows it, valid for the contract. */
const CARD = {
  id: identityIdFactory.create(),
  name: 'Bob',
  email: 'bob@example.test',
  emailVerified: true,
  banned: false,
  operator: false,
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  hasProfile: true,
  lastSeenAt: null,
  banReason: null,
  twoFactor: null,
  organisations: [],
}

/** The procedures over `os`, each answering a fixed output; `overrides` replace some whole. */
export function stubProcedures(
  os: RpcImplementer,
  overrides: Partial<RpcProcedures['accounts']> = {},
): RpcProcedures {
  return {
    accounts: {
      list: os.accounts.list.handler(() => ({ accounts: [], total: 0 })),
      read: os.accounts.read.handler(() => ({ account: CARD })),
      rename: os.accounts.rename.handler(() => undefined),
      'change-email': os.accounts['change-email'].handler(() => undefined),
      ban: os.accounts.ban.handler(() => undefined),
      unban: os.accounts.unban.handler(() => undefined),
      'revoke-sessions': os.accounts['revoke-sessions'].handler(() => undefined),
      'remove-two-factor': os.accounts['remove-two-factor'].handler(() => undefined),
      'send-reset': os.accounts['send-reset'].handler(() => undefined),
      'resend-verification': os.accounts['resend-verification'].handler(() => undefined),
      remove: os.accounts.remove.handler(() => undefined),
      ...overrides,
    },
  }
}
