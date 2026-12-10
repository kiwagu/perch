/**
 * A call of a procedure of the request-reply entry as a device makes it, for the specs that hold
 * the procedures to the platform's actions: `POST /rpc/<the action's path>` with `{ json: <input> }`
 * through the stand, its answer read as oRPC's envelope in place of a route's flat `{ code }`.
 */

import type { Account, Stand } from './stand'

/** An answer of a procedure: its status, and its envelope's code, data and value. */
export interface ProcedureAnswer {
  readonly status: number
  readonly code?: string
  readonly defined?: unknown
  readonly data?: unknown
  /** What a success answered, or the refusal itself. */
  readonly json?: unknown
}

/** The value of `key` in `value` when it is an object that has it. */
function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && key in value
    ? (value as Record<string, unknown>)[key]
    : undefined
}

/** `action` (`accounts.ban`) asked with `input`, as `as` or as a guest. */
export async function askProcedure(
  stand: Stand,
  action: string,
  input: unknown,
  as?: Account,
): Promise<ProcedureAnswer> {
  const answer = await stand.ask({
    method: 'POST',
    path: `/rpc/${action.replaceAll('.', '/')}`,
    ...(as === undefined ? {} : { as }),
    body: { json: input },
  })
  const json = field(answer.body, 'json')
  const code = field(json, 'code')

  return {
    status: answer.status,
    ...(typeof code === 'string' ? { code } : {}),
    ...(field(json, 'defined') === undefined ? {} : { defined: field(json, 'defined') }),
    ...(field(json, 'data') === undefined ? {} : { data: field(json, 'data') }),
    ...(json === undefined ? {} : { json }),
  }
}
