import { describe, expect, it } from 'vitest'

import { CONTRACT_ROLES } from '@workspace/kernel'
import { z } from '@workspace/zod'

import { ENTRY_CODES, PROCEDURE_CODES, type ProcedureName, REFUSAL_STATUS } from './codes'
import { contract } from './index'

/** A procedure of the contract as the walk meets it: its path and what oRPC keeps of it. */
interface Leaf {
  readonly path: string
  readonly errorMap: Readonly<
    Record<string, { readonly status?: number; readonly data?: z.ZodType }>
  >
  readonly meta: { readonly roles: readonly string[] }
  readonly input: z.ZodType
}

/** Every procedure of `router`, a node that carries `~orpc` being one, by its dotted path. */
function leavesOf(router: object, prefix: readonly string[] = []): Leaf[] {
  return Object.entries(router).flatMap(([key, node]: [string, unknown]) => {
    const path = [...prefix, key]

    if (typeof node === 'object' && node !== null && '~orpc' in node) {
      const orpc = (node as { readonly '~orpc': Record<string, unknown> })['~orpc']

      return [
        {
          path: path.join('.'),
          errorMap: orpc['errorMap'] as Leaf['errorMap'],
          meta: orpc['meta'] as Leaf['meta'],
          input: orpc['inputSchema'] as z.ZodType,
        },
      ]
    }

    return typeof node === 'object' && node !== null ? leavesOf(node, path) : []
  })
}

const leaves = leavesOf(contract)

/** A zod check as its definition shows it. */
interface CheckDef {
  readonly check: string
  readonly format?: string
  readonly inclusive?: boolean
  readonly tx?: (input: string) => string
}

/** The `tx` of zod's own trim: the one overwrite an input may carry. */
const TRIM = (
  (z.string().trim()._zod.def.checks ?? expect.unreachable('a trim check'))[0]?._zod
    .def as unknown as CheckDef | undefined
)?.tx

const LENGTH_CHECKS = new Set(['min_length', 'max_length'])

/**
 * What in `schema` (an input object, each property, through `optional` and `default`) uses a form
 * whose bounds JSON Schema does not show: a pipe or a transform, a refinement, an exclusive
 * bound, any overwrite but zod's own trim, a trim after a length check.
 */
function formProblems(schema: z.ZodType, at = 'input'): string[] {
  const def = schema._zod.def as unknown as {
    readonly type: string
    readonly checks?: readonly { readonly _zod: { readonly def: CheckDef } }[]
    readonly innerType?: z.ZodType
    readonly shape?: Readonly<Record<string, z.ZodType>>
  }
  const problems: string[] = []

  if (!['object', 'string', 'number', 'literal', 'optional', 'default'].includes(def.type)) {
    problems.push(`${at}: a ${def.type}`)
  }

  let lengthSeen = false

  for (const { _zod } of def.checks ?? []) {
    const check = _zod.def

    if (LENGTH_CHECKS.has(check.check)) {
      lengthSeen = true
    } else if (check.check === 'overwrite') {
      if (String(check.tx) !== String(TRIM)) {
        problems.push(`${at}: an overwrite other than the trim`)
      } else if (lengthSeen) {
        problems.push(`${at}: a trim after a length check`)
      }
    } else if (check.check === 'number_format') {
      if (check.format !== 'safeint') {
        problems.push(`${at}: a number format ${check.format}`)
      }
    } else if (check.check === 'greater_than' || check.check === 'less_than') {
      if (check.inclusive !== true) {
        problems.push(`${at}: an exclusive bound`)
      }
    } else {
      problems.push(`${at}: a ${check.check} check`)
    }
  }

  if (def.innerType !== undefined) {
    problems.push(...formProblems(def.innerType, at))
  }

  for (const [key, property] of Object.entries(def.shape ?? {})) {
    problems.push(...formProblems(property, `${at}.${key}`))
  }

  return problems
}

describe('the procedure contract', () => {
  it('serves the eleven console actions', () => {
    expect(leaves.map(({ path }) => path).sort()).toEqual(Object.keys(PROCEDURE_CODES).sort())
  })

  it('declares, for each procedure, the entry codes and its own list, each with its status', () => {
    for (const { path, errorMap } of leaves) {
      const own = PROCEDURE_CODES[path as ProcedureName]

      expect(new Set(Object.keys(errorMap)), path).toEqual(new Set([...ENTRY_CODES, ...own]))

      for (const [code, { status }] of Object.entries(errorMap)) {
        expect(status, `${path} ${code}`).toBe(REFUSAL_STATUS[code as keyof typeof REFUSAL_STATUS])
      }
    }
  })

  it('says when to ask again with a rate-limited refusal, in whole seconds from one', () => {
    const limited = leaves.filter(({ errorMap }) => 'rate-limited' in errorMap)

    expect(limited.map(({ path }) => path).sort()).toEqual([
      'accounts.change-email',
      'accounts.resend-verification',
      'accounts.send-reset',
    ])

    for (const { errorMap } of limited) {
      const data = errorMap['rate-limited']?.data ?? expect.unreachable('a data schema')

      expect(data.safeParse({ retryAfter: 1 }).success).toBe(true)
      expect(data.safeParse({ retryAfter: 0 }).success).toBe(false)
      expect(data.safeParse({ retryAfter: 1.5 }).success).toBe(false)
    }
  })

  it('names the operator in the meta of every console procedure, and declares not-operator with it', () => {
    for (const { path, meta, errorMap } of leaves) {
      expect(meta.roles, path).toEqual([CONTRACT_ROLES.operator])
      expect(Object.keys(errorMap), path).toContain('not-operator')
    }
  })

  it('builds its inputs only of forms whose bounds JSON Schema shows', () => {
    expect(leaves.flatMap(({ path, input }) => formProblems(input, path))).toEqual([])
  })

  it('finds each form whose bounds JSON Schema does not show', () => {
    const one = (property: z.ZodType) => formProblems(z.object({ a: property }).strict())

    expect(one(z.string().refine(() => true))).toEqual(['input.a: a custom check'])
    expect(formProblems(z.object({ a: z.string() }).refine(() => true))).toEqual([
      'input: a custom check',
    ])
    expect(one(z.string().transform(String))).toEqual(['input.a: a pipe'])
    expect(one(z.string().pipe(z.string()))).toEqual(['input.a: a pipe'])
    expect(one(z.number().positive())).toEqual(['input.a: an exclusive bound'])
    expect(one(z.string().toLowerCase())).toEqual(['input.a: an overwrite other than the trim'])
    // It trims the sample a reader might try (`'  Ab  '`) as the trim does, and does more.
    expect(one(z.string().overwrite((text) => text.trim().replaceAll('x', '')))).toEqual([
      'input.a: an overwrite other than the trim',
    ])
    expect(one(z.string().max(5).trim())).toEqual(['input.a: a trim after a length check'])
    expect(one(z.string().trim().max(5))).toEqual([])
  })

  it('keeps each object input strict', () => {
    for (const { path, input } of leaves) {
      expect(z.toJSONSchema(input, { io: 'input' }).additionalProperties, path).toBe(false)
    }
  })
})
