import { idSchemas } from '@workspace/ids'
import { CONTRACT_ROLES, CONTRACT_VALUES } from '@workspace/kernel'
import { tenantRole } from '@workspace/replica/protocol'
import { z } from '@workspace/zod'

import { base, errorsOf } from './base'
import { PROCEDURE_CODES, type ProcedureName } from './codes'

/**
 * The text of an id an action names: within the `id` value's bounds. Whether it is an id the
 * gateway issued for a record is the use case's check, never the input's.
 */
const id = z.string().min(CONTRACT_VALUES.id.minLength).max(CONTRACT_VALUES.id.maxLength)

/** An account as the console's list shows it: never a ban's reason. */
export const listedAccountSchema = z.object({
  id: idSchemas.identity.schema,
  name: z.string(),
  email: z.string(),
  emailVerified: z.boolean(),
  banned: z.boolean(),
  operator: z.boolean(),
  createdAt: z.date(),
})

/** An account as its card shows it: what it does not have as `null`. */
export const accountCardSchema = listedAccountSchema.extend({
  hasProfile: z.boolean(),
  lastSeenAt: z.date().nullable(),
  banReason: z.string().nullable(),
  twoFactor: z.string().nullable(),
  organisations: z.array(z.object({ key: z.string(), name: z.string(), role: tenantRole })),
})

/** What a list of accounts is asked for: a part of an email or a name, the page and its size. */
export const accountSearchSchema = z
  .object({
    q: z.string().max(CONTRACT_VALUES['account-search'].maxLength).default(''),
    page: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    size: z.literal([10, 25, 50]),
  })
  .strict()

/** A page of the accounts a search finds, and their number in all. */
export const accountPageSchema = z.object({
  accounts: z.array(listedAccountSchema),
  total: z.number().int().min(0),
})

/** One account's card. */
export const accountAnswerSchema = z.object({ account: accountCardSchema })

/** A procedure of the console: an operator's, with its action's codes declared. */
const operatorProcedure = <const Name extends ProcedureName>(name: Name) =>
  base.meta({ roles: [CONTRACT_ROLES.operator] }).errors(errorsOf(PROCEDURE_CODES[name]))

/** An action on one account the input names by its id, and nothing else. */
const onAccount = z.object({ id }).strict()

/**
 * The console's actions as procedures, one per platform action of the same name: the accounts a
 * search finds a page of, one account's card, and the operator's actions on one account. Each
 * input holds the action's parameters and no other key; a bound whose refusal is `bad-request` is
 * the input's, one with a code of its own (a name's, an email's) is the use case's.
 */
export const accounts = {
  list: operatorProcedure('accounts.list').input(accountSearchSchema).output(accountPageSchema),
  read: operatorProcedure('accounts.read').input(onAccount).output(accountAnswerSchema),
  rename: operatorProcedure('accounts.rename')
    .input(z.object({ id, name: z.string() }).strict())
    .output(z.void()),
  'change-email': operatorProcedure('accounts.change-email')
    .input(z.object({ id, email: z.string() }).strict())
    .output(z.void()),
  ban: operatorProcedure('accounts.ban')
    .input(
      z
        .object({
          id,
          reason: z.string().trim().max(CONTRACT_VALUES['ban-reason'].maxLength).optional(),
        })
        .strict(),
    )
    .output(z.void()),
  unban: operatorProcedure('accounts.unban').input(onAccount).output(z.void()),
  'revoke-sessions': operatorProcedure('accounts.revoke-sessions')
    .input(onAccount)
    .output(z.void()),
  'remove-two-factor': operatorProcedure('accounts.remove-two-factor')
    .input(z.object({ id, factor: id }).strict())
    .output(z.void()),
  'send-reset': operatorProcedure('accounts.send-reset').input(onAccount).output(z.void()),
  'resend-verification': operatorProcedure('accounts.resend-verification')
    .input(onAccount)
    .output(z.void()),
  remove: operatorProcedure('accounts.remove').input(onAccount).output(z.void()),
}
