import { oc } from '@orpc/contract'

import type { PlatformRole } from '@workspace/kernel'
import { z } from '@workspace/zod'

import { ENTRY_CODES, REFUSAL_STATUS, type RefusalCode } from './codes'

/** The platform roles a procedure serves, which the entry's role gate reads. */
export interface PlatformRoleMeta {
  readonly roles: readonly PlatformRole[]
}

/** What a mail past its allowance says: when to ask again, in whole seconds, from one. */
const retryAfter = z.object({ retryAfter: z.number().int().min(1) })

/** A declared error: its status, and for `rate-limited` the data it carries. */
type DeclaredError<Code extends RefusalCode> = Code extends 'rate-limited'
  ? { readonly status: (typeof REFUSAL_STATUS)[Code]; readonly data: typeof retryAfter }
  : { readonly status: (typeof REFUSAL_STATUS)[Code] }

/** The declared errors of `codes`, each with its status (and `rate-limited` its data). */
export function errorsOf<const Codes extends readonly RefusalCode[]>(
  codes: Codes,
): { readonly [Code in Codes[number]]: DeclaredError<Code> } {
  return Object.fromEntries(
    codes.map((code) => [
      code,
      code === 'rate-limited'
        ? { status: REFUSAL_STATUS[code], data: retryAfter }
        : { status: REFUSAL_STATUS[code] },
    ]),
  ) as { readonly [Code in Codes[number]]: DeclaredError<Code> }
}

/** Every procedure's base: no role unless it names one, and the entry codes declared. */
export const base = oc.$meta<PlatformRoleMeta>({ roles: [] }).errors(errorsOf(ENTRY_CODES))
