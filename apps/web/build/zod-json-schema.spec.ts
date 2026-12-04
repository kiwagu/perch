import { join } from 'node:path'
import { runInNewContext } from 'node:vm'

import { build, type Plugin } from 'vite'
import { beforeAll, describe, expect, it } from 'vitest'

import { z } from '@workspace/zod'

import { stripZodJsonSchema } from './zod-json-schema'

/** Texts of Zod's two generator modules. */
const GENERATOR_TEXTS = ['Cycle detected', 'BigInt cannot be represented in JSON Schema']

const UNAVAILABLE =
  "Zod's JSON-schema generator is not in this build (apps/web/build/zod-json-schema.ts)"

/** What the fixture's bundle exports when it runs. */
const Run = z.object({
  fixture: z.object({
    outcomes: z.object({
      accepts: z.boolean(),
      refuses: z.boolean(),
      validates: z.string(),
      bounds: z.array(z.union([z.number(), z.string(), z.null()])),
      method: z.string(),
      generator: z.string(),
      standard: z.string(),
    }),
  }),
})

/** The fixture bundled for a browser with `plugins`, as one script. */
async function bundle(plugins: Plugin[]): Promise<string> {
  const built = await build({
    configFile: false,
    root: join(import.meta.dirname, '..'),
    logLevel: 'silent',
    plugins,
    build: {
      write: false,
      minify: false,
      lib: {
        entry: join(import.meta.dirname, 'zod-json-schema.fixture.ts'),
        formats: ['iife'],
        name: 'fixture',
      },
    },
  })
  const outputs = (Array.isArray(built) ? built : [built]).flatMap((result) =>
    'output' in result ? result.output : [],
  )
  const chunks = outputs.flatMap((output) => (output.type === 'chunk' ? [output.code] : []))

  expect(chunks).toHaveLength(1)

  return chunks.join('')
}

/** What the bundle's outcomes are when it runs. */
function run(script: string) {
  const context: Record<string, unknown> = {}

  runInNewContext(script, context)

  return Run.parse(context).fixture.outcomes
}

describe('stripZodJsonSchema', () => {
  let stripped = ''
  let whole = ''

  beforeAll(async () => {
    stripped = await bundle([stripZodJsonSchema()])
    whole = await bundle([])
  }, 60_000)

  it("leaves Zod's JSON-schema generator out of the bundle, which carries it otherwise", () => {
    for (const text of GENERATOR_TEXTS) {
      expect(whole).toContain(text)
      expect(stripped).not.toContain(text)
    }
  })

  it('keeps parsing, the standard schema and the bounds a schema reads', () => {
    const outcomes = run(stripped)

    expect(outcomes.accepts).toBe(true)
    expect(outcomes.refuses).toBe(false)
    expect(outcomes.validates).toBe(JSON.stringify({ value: 'perch' }))
    expect(outcomes.bounds).toEqual([2, 5, 1, 9, 'safeint'])
    expect({ ...outcomes, method: '', generator: '', standard: '' }).toEqual({
      ...run(whole),
      method: '',
      generator: '',
      standard: '',
    })
  })

  it('fails with a message naming the plugin wherever a JSON schema would be written', () => {
    const outcomes = run(stripped)

    expect(run(whole).method).toContain('"maxLength":5')
    expect(outcomes.method).toBe(UNAVAILABLE)
    expect(outcomes.generator).toBe(UNAVAILABLE)
    expect(outcomes.standard).toBe(UNAVAILABLE)
  })
})
