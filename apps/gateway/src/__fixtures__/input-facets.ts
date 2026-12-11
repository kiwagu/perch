/**
 * What an input takes, param by param, in the terms the platform's actions state them: whether a
 * param is required, and the bounds of its value (its lengths, its pattern, its format, its literal
 * values, its numeric bounds, whether it is a whole number). `inputFacets` reads them from a
 * procedure's input schema as `z.toJSONSchema` shows it, `expectedFacets` from the action's params
 * in the contract, so the spec that holds the procedures to the platform's actions compares the two
 * exactly.
 */

import type { Contract } from '@workspace/ui-contract'
import { attributedCodes, parameterValueOf } from '@workspace/ui-contract'
import { z } from '@workspace/zod'

/** What a param takes. */
export interface Facet {
  readonly required: boolean
  readonly minLength?: number
  readonly maxLength?: number
  readonly pattern?: string
  readonly format?: string
  readonly values?: readonly unknown[]
  readonly minimum?: number
  readonly maximum?: number
  readonly integer?: boolean
}

/** What an input takes, by param. */
export type Facets = Readonly<Record<string, Facet>>

/** The keywords of a value the facets read, as JSON Schema and the contract's resolver write them. */
const keywords = z.looseObject({
  type: z.string().optional(),
  minLength: z.number().optional(),
  maxLength: z.number().optional(),
  pattern: z.string().optional(),
  format: z.string().optional(),
  enum: z.array(z.unknown()).optional(),
  const: z.unknown().optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  default: z.unknown().optional(),
})

type Keywords = z.output<typeof keywords>

/** An object's JSON Schema, as far as the facets read it. */
const objectSchema = z.looseObject({
  properties: z.record(z.string(), keywords).default({}),
  required: z.array(z.string()).default([]),
})

/** The facet of a value with `found`'s keywords, `required` or not. */
function facetOf(required: boolean, found: Keywords): Facet {
  const values = found.enum ?? (found.const === undefined ? undefined : [found.const])

  return {
    required,
    ...(found.minLength === undefined ? {} : { minLength: found.minLength }),
    ...(found.maxLength === undefined ? {} : { maxLength: found.maxLength }),
    ...(found.pattern === undefined ? {} : { pattern: found.pattern }),
    ...(found.format === undefined ? {} : { format: found.format }),
    ...(values === undefined ? {} : { values }),
    ...(found.minimum === undefined ? {} : { minimum: found.minimum }),
    ...(found.maximum === undefined ? {} : { maximum: found.maximum }),
    ...(found.type === 'integer' ? { integer: true } : {}),
  }
}

/** What the input `schema` (a procedure's) takes, as its JSON Schema for its input shows it. */
export function inputFacets(schema: unknown): Facets {
  if (!(schema instanceof z.ZodType)) {
    throw new Error('the input is no schema')
  }

  const { properties, required } = objectSchema.parse(z.toJSONSchema(schema, { io: 'input' }))

  return Object.fromEntries(
    Object.entries(properties).map(([name, found]) => [
      name,
      // A param with a default is one a call may leave out.
      facetOf(required.includes(name) && found.default === undefined, found),
    ]),
  )
}

/** The keywords a `page` or a `size` of an action may not write: its bounds are the entry's. */
const BOUNDS = ['minLength', 'maxLength', 'pattern', 'format', 'enum', 'minimum', 'maximum']

/**
 * What the contract's action `action` takes, by param: each param required unless it says
 * `optional`; one whose refusals have codes of their own (a name's, an email's) its requiredness
 * alone, its bounds being the use case's; `page` a whole number from 1, `size` the action's page
 * sizes; any other the constraints of the value it resolves to. A `page` or `size` that declares a
 * bound of its own, inline or through a value it refers to, is a form the entry does not take.
 */
export function expectedFacets(action: string, contract: Contract): Facets {
  const { platform } = contract.screens
  const declared = platform.actions[action]

  if (declared === undefined) {
    throw new Error(`the contract declares no ${action}`)
  }

  const attributed = attributedCodes(`platform.${action}`, platform)

  return Object.fromEntries(
    Object.entries(declared.params ?? {}).map(([name, param]): [string, Facet] => {
      const required = param.optional !== true

      if ((attributed[name] ?? []).length > 0) {
        return [name, { required }]
      }

      if (name === 'page' || name === 'size') {
        const written = param as Readonly<Record<string, unknown>>

        if (param.value !== undefined || BOUNDS.some((bound) => written[bound] !== undefined)) {
          throw new Error(`${action}'s ${name} declares a bound: a form the entry does not take`)
        }

        if (name === 'page') {
          return [name, { required, minimum: 1, maximum: Number.MAX_SAFE_INTEGER, integer: true }]
        }

        const sizes = declared.paged?.sizes

        if (sizes === undefined) {
          throw new Error(`${action}'s size names no page sizes`)
        }

        return [name, { required, values: [...sizes] }]
      }

      const value = keywords.parse(
        parameterValueOf(`platform.${action}`, name, platform, contract.model),
      )

      return [name, facetOf(required, value)]
    }),
  )
}
