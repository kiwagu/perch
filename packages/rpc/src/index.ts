/**
 * The procedure contract of the gateway's request-reply entry: each platform action the entry
 * serves, by the action's name, with its input, its output, the codes it refuses with and the
 * platform roles it serves. The gateway implements it; the web calls it with a typed client.
 */

import { accounts } from './accounts'

export {
  accountAnswerSchema,
  accountCardSchema,
  accountPageSchema,
  accountSearchSchema,
  listedAccountSchema,
} from './accounts'
export type { PlatformRoleMeta } from './base'
export {
  ENTRY_CODES,
  PROCEDURE_CODES,
  type ProcedureCode,
  type ProcedureName,
  REFUSAL_STATUS,
  type RefusalCode,
} from './codes'

/** Every procedure of the entry, by the platform action it serves. */
export const contract = { accounts }

export type RpcContract = typeof contract
