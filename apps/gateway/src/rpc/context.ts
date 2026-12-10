import type { BearerCaller } from '../auth/bearer-caller'

/**
 * What the entry hands every call: the raw request, which the session middleware reads its headers
 * from and a procedure its origin and signal, and the client address the server computed for it.
 */
export interface RpcInitialContext {
  readonly request: Request
  readonly from: string
}

/** The signed-in caller the session middleware admitted. */
export type RpcCaller = Extract<BearerCaller, { readonly kind: 'caller' }>

/** What a procedure gets: the initial context and its admitted caller. */
export type RpcContext = RpcInitialContext & { readonly caller: RpcCaller }
