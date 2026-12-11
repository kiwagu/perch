/**
 * The console's procedures at the gateway's request-reply entry (`<baseUrl>/rpc`), for an
 * operator, through oRPC's client over the RPC protocol: a page of the platform's accounts, one
 * account's card, and the actions on an account. Each call is made with the credentials of the
 * tab when it starts, read once (the identity the tab shows, the session token saved for it and
 * the sign-in that saved it), and the device's id (`X-Perch-Device`). A refusal because that
 * identity is no operator (`not-operator`) takes `operator` off the roles this browser keeps for
 * that sign-in alone, whichever sign-in the tab or the browser shows by the time it is answered:
 * a later one, of the same account or not, keeps the roles its own welcome brought.
 */

import { createORPCClient, ORPCError } from '@orpc/client'
import { RPCLink } from '@orpc/client/fetch'
import type { ContractRouterClient } from '@orpc/contract'
import { err, errAsync, ok, type Result, ResultAsync } from 'neverthrow'

import type { IdentityId } from '@workspace/ids'
import type { PlatformRole } from '@workspace/kernel'
import { CONTRACT_ROLES, ExceptionBase } from '@workspace/kernel'
import {
  accountAnswerSchema,
  accountPageSchema,
  accountSearchSchema,
  REFUSAL_STATUS,
  type RpcContract,
} from '@workspace/rpc'
import type { z } from '@workspace/zod'

import {
  type AccountCard,
  type AccountsPort,
  BAN_CODES,
  CHANGE_EMAIL_CODES,
  type ConsoleFailure,
  LIST_CODES,
  READ_CODES,
  REMOVE_CODES,
  REMOVE_TWO_FACTOR_CODES,
  RENAME_CODES,
  RESEND_VERIFICATION_CODES,
  REVOKE_SESSIONS_CODES,
  SEND_RESET_CODES,
  UNBAN_CODES,
} from '../platform/accounts.port'

import type { Fetcher } from './gateway-auth'

/** The identity a request is made for, and the session token it presents. */
export interface Credentials {
  readonly identity: IdentityId
  readonly token: string
  /** The sign-in this browser keeps the token under: what a refusal of it changes is its own. */
  readonly signIn: string
}

export interface AccountsDeps {
  /**
   * The credentials of a request, read once as it starts: the identity the tab shows and the
   * session token this browser saved for it; none while it shows nobody or keeps another's token.
   */
  readonly credentials: () => Credentials | undefined
  /** The device's own id, named in every call. */
  readonly device: () => string
  /**
   * Takes `role` off the roles this browser keeps for the sign-in `asker` names, and from no other
   * sign-in.
   */
  readonly dropRole: (asker: Credentials, role: PlatformRole) => void
  readonly fetcher?: Fetcher
}

/** The console's procedures, as oRPC's client calls them. */
type AccountsClient = ContractRouterClient<RpcContract>['accounts']

/** What `list` is asked with, and what it and `read` answer, as the contract has them. */
const listInput = accountSearchSchema
const listOutput = accountPageSchema
const readOutput = accountAnswerSchema

/** `failed`, naming what answered otherwise than the contract says. */
const otherShape = (what: string): ConsoleFailure<'failed'> => ({
  code: 'failed',
  message: `the gateway answered ${what} of another shape`,
})

/**
 * An answer that is not the entry's (the front's page of a failure, a proxy's text, another route's
 * JSON), which oRPC's link would read as an empty one.
 */
class ForeignAnswerException extends ExceptionBase {
  readonly code = 'web:FOREIGN_ANSWER'
}

/** What a call of a procedure is answered with when it is done: a value, or nothing. */
type Answer = 'value' | 'nothing'

/** The keys of the entry's answer of a value: the value and the meta of its dates. */
const VALUE_KEYS = new Set(['json', 'meta'])

/** `value` as an object, or none when it is no object. */
function objectOf(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined
}

/** The JSON object `text` holds, or none when it holds no object. */
function parsedObject(text: string): Readonly<Record<string, unknown>> | undefined {
  try {
    return objectOf(JSON.parse(text))
  } catch {
    return undefined
  }
}

/** Whether a done call's `body` is the entry's answer of `expected`. */
function doneAnswer(body: Readonly<Record<string, unknown>>, expected: Answer): boolean {
  const keys = Object.keys(body)

  if (expected === 'nothing') {
    return keys.length === 0
  }

  return (
    keys.includes('json') &&
    keys.every((key) => VALUE_KEYS.has(key)) &&
    (body['meta'] === undefined || Array.isArray(body['meta']))
  )
}

/** Whether `wait` is a whole number of seconds from one. */
const wholeWait = (wait: unknown) => typeof wait === 'number' && Number.isInteger(wait) && wait >= 1

/** The keys of a declared refusal as the entry writes it. */
const REFUSAL_KEYS = new Set(['defined', 'code', 'status', 'message', 'data'])

/** Whether `data` is what a refusal of `code` carries: `rate-limited` its wait alone, any other none. */
function refusalData(code: unknown, data: unknown): boolean {
  if (code !== 'rate-limited') {
    return data === undefined
  }

  const wait = objectOf(data)

  return wait !== undefined && Object.keys(wait).length === 1 && wholeWait(wait['retryAfter'])
}

/**
 * Whether a refusal's `body` is one the entry gives with `status`: an oRPC refusal declared by the
 * procedure, in the entry's own envelope (`{ json }`, the refusal's keys alone, its message its
 * code), carries its code, the status its code answers with and the status it came with, all three
 * one, and the data its code carries (`rate-limited` a whole wait from one, any other none). A body
 * that declares no refusal is left to the link, which fails it.
 */
function refusalOf(body: Readonly<Record<string, unknown>> | undefined, status: number): boolean {
  const refusal = objectOf(body?.['json'])

  if (refusal?.['defined'] !== true) {
    return true
  }

  const code = refusal['code']
  const declared = Object.entries(REFUSAL_STATUS).find(([each]) => each === code)?.[1]

  return (
    Object.keys(body ?? {}).length === 1 &&
    Object.keys(refusal).every((key) => REFUSAL_KEYS.has(key)) &&
    refusal['message'] === code &&
    declared === status &&
    refusal['status'] === status &&
    refusalData(code, refusal['data'])
  )
}

/** Whether `response` says its body is JSON: its media type, its parameters left out. */
const jsonBody = (response: Response) =>
  (response.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase() ===
  'application/json'

/**
 * Whether `response` is no answer of the entry to a call `expected` to answer a value or nothing:
 * a done call is answered 200 with JSON, `{ json, meta? }` for a value and `{}` for nothing, so any
 * other done answer (no body, another object) is not the entry's, though oRPC's link would read it
 * as an empty answer; the entry answers no other status below 400 (another success's, a
 * redirect's); a refusal is the entry's only as JSON whose declared code, statuses and data agree
 * (a failure of the front that carries a refusal's body is not). An empty refusal is left to the
 * link, which fails it.
 */
async function foreign(response: Response, expected: Answer): Promise<boolean> {
  const text = await response.clone().text()
  const json = jsonBody(response)

  if (response.status === 200) {
    const body = json ? parsedObject(text) : undefined

    return body === undefined || !doneAnswer(body, expected)
  }

  if (response.status < 400) {
    return true
  }

  return text !== '' && (!json || !refusalOf(parsedObject(text), response.status))
}

/** Why a call failed for no code of its action: the code or the kind of the error, never a body. */
function failedOf(error: unknown): ConsoleFailure<'failed'> {
  if (error instanceof ORPCError) {
    const code: unknown = error.code

    return { code: 'failed', message: `the gateway answered ${String(code)}` }
  }

  // Its message names the status alone, never a body.
  if (error instanceof ForeignAnswerException) {
    return { code: 'failed', message: error.message }
  }

  return {
    code: 'failed',
    message: error instanceof Error ? `the call failed: ${error.name}` : 'the call failed',
  }
}

/** The card of `account` as the port shows it: what it lacks left out rather than `null`. */
function cardView(account: z.output<typeof readOutput>['account']): AccountCard {
  const { lastSeenAt, banReason, twoFactor, ...rest } = account

  return {
    ...rest,
    ...(lastSeenAt === null ? {} : { lastSeenAt }),
    ...(banReason === null ? {} : { banReason }),
    ...(twoFactor === null ? {} : { twoFactor }),
  }
}

/**
 * The console's procedures at `<baseUrl>/rpc` (`baseUrl` absolute, as oRPC's link takes it): each
 * failure one of its action's codes, `failed` for any other; `list` and `read` answers held to the
 * contract's outputs, an answer of another shape `failed`; an action's success carries nothing.
 */
export function accountsApi(baseUrl: string, deps: AccountsDeps): AccountsPort {
  const fetcher: Fetcher = deps.fetcher ?? ((url, init) => fetch(url, init))
  /**
   * The request oRPC's link builds, sent through the fetcher with the link's own options (it asks
   * a redirect to be answered, never followed); an answer that is not the entry's refused.
   */
  const bridgeFor =
    (expected: Answer) =>
    async (request: Request, init: { readonly redirect?: RequestRedirect }): Promise<Response> => {
      const response = await fetcher(request.url, {
        ...init,
        method: request.method,
        headers: Object.fromEntries(request.headers),
        body: await request.text(),
        signal: request.signal,
      })

      if (await foreign(response, expected)) {
        throw new ForeignAnswerException(
          `the gateway answered ${response.status}, not as its entry answers`,
        )
      }

      return response
    }

  /** One call with the credentials of its start; a `not-operator` drops that sign-in's role. */
  const asking = <T, Code extends string>(
    codes: readonly Code[],
    call: (client: AccountsClient) => Promise<T>,
    expected: Answer = 'nothing',
  ): ResultAsync<T, ConsoleFailure<Code | 'failed'>> => {
    const asker = deps.credentials()

    if (asker === undefined) {
      return errAsync({ code: 'failed', message: 'no credentials' })
    }

    const client: ContractRouterClient<RpcContract> = createORPCClient(
      new RPCLink({
        url: `${baseUrl}/rpc`,
        headers: { Authorization: `Bearer ${asker.token}`, 'X-Perch-Device': deps.device() },
        fetch: bridgeFor(expected),
      }),
    )

    return new ResultAsync(
      (async (): Promise<Result<T, ConsoleFailure<Code | 'failed'>>> => {
        try {
          return ok(await call(client.accounts))
        } catch (error) {
          const code: unknown = error instanceof ORPCError && error.defined ? error.code : undefined
          const own = codes.find((each) => each === code)

          if (own === undefined) {
            return err(failedOf(error))
          }

          if (own === 'not-operator') {
            deps.dropRole(asker, CONTRACT_ROLES.operator)
          }

          return err({ code: own, message: `the gateway refused: ${own}` })
        }
      })(),
    )
  }

  /** An action done: its answer carries nothing, and one that carries something is no answer of it. */
  const done = <Code extends string>(acted: ResultAsync<unknown, ConsoleFailure<Code>>) =>
    acted.andThen((answer) =>
      answer === undefined ? ok(undefined) : err(otherShape("an action's answer")),
    )

  return {
    list: (search) => {
      const input = listInput.safeParse(search)

      return input.success
        ? asking(LIST_CODES, (client) => client.list(input.data), 'value').andThen((answer) => {
            const page = listOutput.safeParse(answer)

            return page.success ? ok(page.data) : err(otherShape('a page'))
          })
        : errAsync({ code: 'failed', message: 'a search the console does not take' })
    },
    read: (id) =>
      asking(READ_CODES, (client) => client.read({ id }), 'value').andThen((answer) => {
        const card = readOutput.safeParse(answer)

        return card.success ? ok(cardView(card.data.account)) : err(otherShape('a card'))
      }),
    rename: (id, name) => done(asking(RENAME_CODES, (client) => client.rename({ id, name }))),
    changeEmail: (id, email) =>
      done(asking(CHANGE_EMAIL_CODES, (client) => client['change-email']({ id, email }))),
    // The entry trims the reason: an empty one is none.
    ban: (id, reason) => done(asking(BAN_CODES, (client) => client.ban({ id, reason }))),
    unban: (id) => done(asking(UNBAN_CODES, (client) => client.unban({ id }))),
    revokeSessions: (id) =>
      done(asking(REVOKE_SESSIONS_CODES, (client) => client['revoke-sessions']({ id }))),
    removeTwoFactor: (id, factor) =>
      done(
        asking(REMOVE_TWO_FACTOR_CODES, (client) => client['remove-two-factor']({ id, factor })),
      ),
    sendReset: (id) => done(asking(SEND_RESET_CODES, (client) => client['send-reset']({ id }))),
    resendVerification: (id) =>
      done(asking(RESEND_VERIFICATION_CODES, (client) => client['resend-verification']({ id }))),
    remove: (id) => done(asking(REMOVE_CODES, (client) => client.remove({ id }))),
  }
}
