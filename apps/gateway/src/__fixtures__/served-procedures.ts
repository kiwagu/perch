/**
 * The procedures a router serves, for the specs that hold the entry to the platform's actions:
 * each by the platform action it serves (its path joined by `.`), with the codes it declares, the
 * platform roles its meta names and its input's schema.
 */

import { traverseContractProcedures } from '@orpc/server'

import { z } from '@workspace/zod'

import type { RpcEntry } from '../rpc'

/** A procedure a router serves. */
export interface ServedProcedure {
  readonly action: string
  readonly errors: readonly string[]
  readonly roles: readonly string[]
  readonly input: unknown
}

/** The meta a procedure of the entry carries. */
const procedureMeta = z.object({ roles: z.array(z.string()) })

/** Every procedure `router` serves, in its order. */
export function servedProcedures(router: RpcEntry['router']): readonly ServedProcedure[] {
  const served: ServedProcedure[] = []

  traverseContractProcedures({ path: [], router }, ({ path, contract }) => {
    const { errorMap, meta, inputSchema } = contract['~orpc']

    served.push({
      action: path.join('.'),
      errors: Object.keys(errorMap),
      roles: procedureMeta.parse(meta).roles,
      input: inputSchema,
    })
  })

  return served
}
