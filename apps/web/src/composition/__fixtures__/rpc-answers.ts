/**
 * The answers of the gateway's request-reply entry as oRPC's RPC protocol writes them, for the
 * specs of the web's adapters over the fake `fetch` (`gateway-fetch.ts`): a value with the meta
 * that names its dates, the empty answer of a procedure with no output, and a declared refusal.
 */

import { StandardRPCJsonSerializer } from '@orpc/client/standard'

/** A 200 answering `value`, its dates named in `meta` as the entry writes them. */
export const rpcOk = (value: unknown) => () => {
  const [json, meta] = new StandardRPCJsonSerializer().serialize(value)

  return Promise.resolve(Response.json(meta.length === 0 ? { json } : { json, meta }))
}

/** The 200 of a procedure with no output. */
export const rpcVoid = () => () => Promise.resolve(Response.json({}))

/** A refusal the procedure declares: `code` with its `status`, and its data when it has one. */
export const rpcRefused = (code: string, status: number, data?: unknown) => () =>
  Promise.resolve(
    Response.json(
      {
        json: {
          defined: true,
          code,
          status,
          message: code,
          ...(data === undefined ? {} : { data }),
        },
      },
      { status },
    ),
  )
