import { err, ok, type Result, ResultAsync } from 'neverthrow'

import { type DataError, dataError, fromDriverValue, type LocalDb } from '@workspace/data'
import type { LinkCheck, LinkState } from '@workspace/notifications'
import { z } from '@workspace/zod'

import type { LinkStates } from '../application/link-states.port'

import linkAccountStatement from './surql/link-account.surql'
import linkInvitationStatement from './surql/link-invitation.surql'
import linkPendingStatement from './surql/link-pending.surql'

const accountRow = z.object({ email: z.string(), email_verified: z.boolean() })
const pendingRow = z.object({ value: z.string(), expires_at: z.date() })
const invitationRow = z.object({ token: z.string(), expires_at: z.date() })

/** A row a read answered, or none; a row of another shape is a broken schema. */
function rowOf<T>(
  schema: z.ZodType<T>,
  value: unknown,
  what: string,
): Result<T | undefined, DataError> {
  if (value === undefined || value === null) {
    return ok(undefined)
  }

  const row = schema.safeParse(fromDriverValue(value))

  return row.success
    ? ok(row.data)
    : err(dataError('data:QUERY_FAILED', `${what} has an unknown shape`))
}

/** The identifier a pending link's row is kept under. */
const pendingIdentifier = (
  check: Extract<LinkCheck, { link: 'reset-password' | 'confirm-email' | 'delete-account' }>,
): string => {
  switch (check.link) {
    case 'reset-password':
      return `reset-password:${check.token}`
    case 'confirm-email':
      return `change-email:${check.identity}`
    case 'delete-account':
      return `delete-account:${check.identity}`
  }
}

/**
 * The links of queued mails as the directory holds them now: a verification's account, the pending
 * row of a reset, a change of the email or a deletion (none once its account is gone), an
 * invitation. Each is one read; a failure
 * names the link's kind, never its token.
 */
export class SurrealLinkStates implements LinkStates {
  readonly #db: LocalDb

  constructor(options: { readonly db: LocalDb }) {
    this.#db = options.db
  }

  read(check: LinkCheck): ResultAsync<LinkState, DataError> {
    switch (check.link) {
      case 'verification':
        return this.#one(linkAccountStatement, { identity: check.identity }, 'an account').andThen(
          (value) =>
            rowOf(accountRow, value, 'an account').map(
              (row): LinkState => ({
                link: 'verification',
                account: row && { email: row.email, verified: row.email_verified },
              }),
            ),
        )
      case 'invitation':
        return this.#one(
          linkInvitationStatement,
          { invitation: check.invitation },
          'an invitation',
        ).andThen((value) =>
          rowOf(invitationRow, value, 'an invitation').map(
            (row): LinkState => ({
              link: 'invitation',
              invitation: row && {
                token: row.token,
                expiresAt: row.expires_at.getTime(),
              },
            }),
          ),
        )
      default:
        return this.#one(
          linkPendingStatement,
          { identifier: pendingIdentifier(check), identity: check.identity },
          `a ${check.link} link`,
        ).andThen((value) =>
          rowOf(pendingRow, value, `a ${check.link} link`).map(
            (row): LinkState => ({
              link: check.link,
              row: row && {
                value: row.value,
                expiresAt: row.expires_at.getTime(),
              },
            }),
          ),
        )
    }
  }

  #one(
    statement: string,
    vars: Record<string, unknown>,
    what: string,
  ): ResultAsync<unknown, DataError> {
    return ResultAsync.fromPromise(this.#db.db.query<[unknown]>(statement, vars), (cause) =>
      dataError('data:QUERY_FAILED', `${what} could not be read`, cause),
    ).map(([value]) => value)
  }
}
