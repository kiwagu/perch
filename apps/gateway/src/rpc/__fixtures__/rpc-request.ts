/**
 * Calls of the request-reply entry as a device makes them, for its specs: the headers a console
 * call carries (its sender's token as `Authorization: Bearer`, its device as `X-Perch-Device`) and
 * the RPC body `{ json: <input> }`; and the answer read back as its envelope.
 */

import { expect } from 'vitest'

import { DEVICE_HEADER } from '../../auth/bearer-caller'
import type { SignedIn } from '../../console/__fixtures__/operators'

/** What a call carries: whose session, from which device, which input, by which method. */
export interface RpcAsk {
  /** The account whose token goes as `Authorization: Bearer`, from its own device. */
  readonly as?: SignedIn
  /** The token sent instead of the sender's own; `null` sends no `Authorization`. */
  readonly token?: string | null
  /** The `X-Perch-Device` header instead of the sender's device; `null` leaves it out. */
  readonly device?: string | null
  /** The input, sent as `{ json: <input> }`, or a text sent as the body as it is; none when left out. */
  readonly body?: unknown
  /** The method, POST unless named. */
  readonly method?: string
}

/** A call of `method` (POST unless named) to `path`, as `ask` says. */
export function rpcRequest(path: string, ask: RpcAsk = {}): Request {
  const headers = new Headers()
  const token = ask.token === undefined ? ask.as?.token : ask.token
  const device = ask.device === undefined ? ask.as?.device : ask.device
  const method = ask.method ?? 'POST'
  const url = `http://gateway.test${path}`

  if (token !== undefined && token !== null) {
    headers.set('Authorization', `Bearer ${token}`)
  }

  if (device !== undefined && device !== null) {
    headers.set(DEVICE_HEADER, device)
  }

  if (ask.body === undefined) {
    return new Request(url, { method, headers })
  }

  headers.set('Content-Type', 'application/json')

  return new Request(url, {
    method,
    headers,
    body: typeof ask.body === 'string' ? ask.body : JSON.stringify({ json: ask.body }),
  })
}

/** An answer of the entry: its status, its code and data, and the headers its specs read. */
export interface Envelope {
  readonly status: number
  /** The code of a refusal (in its `json`) or of an answer that is no envelope (405). */
  readonly code: string | undefined
  /** Whether the refusal is one the procedure declares. */
  readonly defined: unknown
  /** What a refusal carries besides its code. */
  readonly data: unknown
  readonly allow: string | null
  readonly wwwAuthenticate: string | null
  /** The body as it came. */
  readonly text: string
}

/** The JSON a body holds, or none when it holds none. */
function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

/** The value of `key` in `value` when it is an object that has it. */
function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && key in value
    ? (value as Record<string, unknown>)[key]
    : undefined
}

/** `response` read as the entry's envelope; the test fails when the entry answered nothing. */
export async function envelope(response: Response | undefined): Promise<Envelope> {
  if (response === undefined) {
    return expect.unreachable('the entry answered nothing')
  }

  const text = await response.text()
  const body = jsonOf(text)
  const inner = field(body, 'json') ?? body
  const code = field(inner, 'code')

  return {
    status: response.status,
    code: typeof code === 'string' ? code : undefined,
    defined: field(inner, 'defined'),
    data: field(inner, 'data'),
    allow: response.headers.get('Allow'),
    wwwAuthenticate: response.headers.get('WWW-Authenticate'),
    text,
  }
}
