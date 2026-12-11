import type { ResultAsync } from 'neverthrow'

import type { DataError } from '@workspace/data'
import { ExceptionBase } from '@workspace/kernel'

import type { RpcContext } from '../../rpc'
import type { AccountCard, AccountPage, ListedAccount } from '../account-directory'
import type { ConsoleAsker } from '../application/console.port'
import type { PlainRefusalCode, RateLimited, Refused } from '../console-refusal'

/** The operator's call as the console's use cases take it: who, from where, to which origin. */
export function askerOf(context: RpcContext): ConsoleAsker {
  return {
    operator: context.caller.identity,
    from: context.from,
    origin: new URL(context.request.url).origin,
    signal: context.request.signal,
  }
}

/** A refusal a use case answered that its procedure does not declare: the types keep it out. */
class UndeclaredRefusalException extends ExceptionBase {
  readonly code = 'gateway:UNDECLARED_REFUSAL'
}

/** A procedure's constructor of one of its declared refusals, its message its code. */
type Thrower = (options: { readonly message: string }) => Error

/** A procedure's constructor of `rate-limited`, which says when to ask again. */
type LimitThrower = (options: {
  readonly message: string
  readonly data: { readonly retryAfter: number }
}) => Error

/** The codes of the refusals in `E`. */
type CodeOf<E> = E extends Refused<infer Code> ? Code : never

/**
 * The declared errors a procedure answers a use case's `E` with: one per refusal `E` holds,
 * `rate-limited` when `E` may wait, and `internal`.
 */
export type ThrowersFor<E> = Readonly<Record<CodeOf<E> | 'internal', Thrower>> &
  ([Extract<E, RateLimited>] extends [never] ? unknown : { readonly 'rate-limited': LimitThrower })

/** A procedure's declared errors, as `answered` looks one up by its code. */
type Throwers = { readonly internal: Thrower; readonly 'rate-limited'?: LimitThrower } & Readonly<
  Partial<Record<PlainRefusalCode, Thrower>>
>

/**
 * The procedure's answer to a use case's `result`: its value, or the declared error its refusal
 * names (with its code as the message), `rate-limited` with the seconds to wait, or, for a failure
 * of the gateway, `internal` once `onFailure` heard it (its code and message, never its cause).
 * `errors` declares every refusal `result` may hold, which the types require of the procedure.
 */
export async function answered<T, E extends Refused<PlainRefusalCode> | RateLimited | DataError>(
  result: ResultAsync<T, E>,
  errors: ThrowersFor<E> & Throwers,
  onFailure: (error: DataError) => void,
): Promise<T> {
  const answer = await result

  if (answer.isOk()) {
    return answer.value
  }

  const throwers: Throwers = errors
  const error: Refused<PlainRefusalCode> | RateLimited | DataError = answer.error

  if (!('kind' in error)) {
    onFailure(error)

    throw throwers.internal({ message: 'internal' })
  }

  if (error.kind === 'rate-limited') {
    const limited = throwers['rate-limited']

    if (limited === undefined) {
      throw new UndeclaredRefusalException('the procedure declares no rate-limited')
    }

    throw limited({ message: 'rate-limited', data: { retryAfter: error.retryAfter } })
  }

  const refusal = throwers[error.code]

  if (refusal === undefined) {
    throw new UndeclaredRefusalException(`the procedure declares no ${error.code}`)
  }

  throw refusal({ message: error.code })
}

/** An account as the list answers it: never a ban's reason. */
const listedOf = (account: ListedAccount) => ({
  id: account.id,
  name: account.name,
  email: account.email,
  emailVerified: account.emailVerified,
  banned: account.banned,
  operator: account.operator,
  createdAt: account.createdAt,
})

/** A page of accounts as the list answers it. */
export const listedOutput = (page: AccountPage) => ({
  accounts: page.accounts.map(listedOf),
  total: page.total,
})

/** An account as its card answers it: what it does not have as `null`. */
export const cardOutput = (account: AccountCard) => ({
  account: {
    ...listedOf(account),
    hasProfile: account.hasProfile,
    lastSeenAt: account.lastSeenAt ?? null,
    banReason: account.banReason ?? null,
    twoFactor: account.twoFactor ?? null,
    organisations: [...account.organisations],
  },
})
