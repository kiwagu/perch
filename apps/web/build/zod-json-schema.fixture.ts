/**
 * What a browser bundle of the shared Zod instance does, as plain values: `zod-json-schema.spec.ts`
 * bundles this file with and without the stand-ins for Zod's JSON-schema generator, and runs it.
 */

import { z } from '@workspace/zod'

const name = z.string().min(2).max(5)
const count = z.number().int().min(1).max(9)

/** What `run` gives, as JSON, or the message of what it throws. */
function outcome(run: () => unknown): string {
  try {
    return JSON.stringify(run())
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

export const outcomes = {
  accepts: name.safeParse('perch').success,
  refuses: name.safeParse('p').success,
  validates: outcome(() => name['~standard'].validate('perch')),
  bounds: [name.minLength, name.maxLength, count.minValue, count.maxValue, count.format],
  method: outcome(() => name.toJSONSchema()),
  generator: outcome(() => z.toJSONSchema(name)),
  standard: outcome(() => name['~standard'].jsonSchema.input({ target: 'draft-2020-12' })),
}
