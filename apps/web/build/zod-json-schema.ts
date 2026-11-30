/**
 * A build without Zod's JSON-schema generator. Zod gives every schema a `toJSONSchema()` method
 * and the standard schema's `jsonSchema`, so its two generator modules
 * (`zod/v4/core/to-json-schema.js` and `json-schema-processors.js`) are bundled with any use of
 * `z`, though nothing the browser runs writes a JSON schema: the contract's schemas are written by
 * the engine's command line, under Bun, which keeps the generator. Here each of the two modules is
 * replaced by one with the same exports, each failing with a message that names this file when
 * called. Zod reaches two kinds of export without writing a schema, and they keep working:
 * `aggregateChecks`, which a schema's bounds (`maxLength`, `minValue` and the like) read, stays
 * Zod's own, and the factories of the two methods return the failing function rather than fail
 * themselves, since Zod calls the standard schema's factory the first time a schema's standard
 * schema is read, to validate with it as well.
 */

import { readFileSync } from 'node:fs'

import { type Plugin, parseSync } from 'vite'

/** The two generator modules of Zod's core, as the bundler resolves them. */
const GENERATOR = /[\\/]zod[\\/]v4[\\/]core[\\/](?:to-json-schema|json-schema-processors)\.js$/

/** The query that loads a generator module unchanged, for the exports that stay Zod's own. */
const ZODS_OWN = '?zods-own'

/** What an export Zod reaches without writing a schema becomes. */
type Kept = 'zods-own' | 'method'

const KEPT: ReadonlyMap<string, Kept> = new Map([
  ['aggregateChecks', 'zods-own'],
  ['createToJSONSchemaMethod', 'method'],
  ['createStandardJSONSchemaMethod', 'method'],
])

const UNAVAILABLE =
  "Zod's JSON-schema generator is not in this build (apps/web/build/zod-json-schema.ts)"

/** The names the module at `id` exports; a form a stand-in cannot repeat fails the build. */
function exportsOf(id: string): string[] {
  const { module, errors } = parseSync(id, readFileSync(id, 'utf8'))

  if (errors.length > 0) {
    throw new Error(`${id} does not parse: ${errors.map(({ message }) => message).join('; ')}`)
  }

  return module.staticExports.flatMap(({ entries }) =>
    entries.map(({ exportName }) => {
      if (exportName.kind !== 'Name' || exportName.name === null) {
        throw new Error(`${id} has an export a stand-in cannot repeat (${exportName.kind})`)
      }

      return exportName.name
    }),
  )
}

/** The module that stands in for the generator module at `id`, with the same exports. */
function standIn(id: string): string {
  const names = exportsOf(id)
  const kept = (kind: Kept | undefined) => names.filter((name) => KEPT.get(name) === kind)
  const own = kept('zods-own')

  return [
    `const unavailable = () => { throw new Error(${JSON.stringify(UNAVAILABLE)}) }`,
    'const method = () => unavailable',
    `export { ${kept(undefined)
      .map((name) => `unavailable as ${name}`)
      .join(', ')} }`,
    `export { ${kept('method')
      .map((name) => `method as ${name}`)
      .join(', ')} }`,
    ...(own.length > 0
      ? [`export { ${own.join(', ')} } from ${JSON.stringify(id + ZODS_OWN)}`]
      : []),
  ].join('\n')
}

/** Replaces Zod's JSON-schema generator in a build with modules that fail when called. */
export function stripZodJsonSchema(): Plugin {
  return {
    name: 'perch:strip-zod-json-schema',
    apply: 'build',
    load: (id) => (GENERATOR.test(id) ? standIn(id) : undefined),
  }
}
