/**
 * One end-to-end scenario in the spec-instruction shape: what the loader parses a file of
 * `tests/e2e/scenarios` into, and what the manifest carries.
 */

import { z } from '@workspace/zod'

import { kebabNameSchema, roleSchema } from '../names.schema'

import { GROUP_MARK, letterOf } from './cast'

/** The second segment of a scenario's id, from the entity on its own to one function. */
const LAYERS = {
  base: 'the entity works on its own',
  flows: 'several roles or devices meet',
  features: 'how one function behaves',
} as const

export const SCENARIO_LAYERS: readonly string[] = Object.keys(LAYERS)

const layers = SCENARIO_LAYERS.map((layer) => `\`${layer}\``).join(', ')

export const scenarioSchema = z
  .strictObject({
    id: z
      .string()
      .regex(/^[a-z][a-z0-9-]*(\/[a-z][a-z0-9-]*){2,3}$/)
      .describe(
        `\`<entity>/<layer>/<slug>\` or \`<entity>/<layer>/<area>/<slug>\`, the layer one of ${layers}: the path of \`tests/e2e/scenarios/<id>.md\` and of its test. See the rule \`scenario-files\`.`,
      ),
    title: z.string().min(1).describe('What the scenario checks, in a few words.'),
    tags: z.array(z.enum(['smoke', 'full'])).describe('The test tags: `smoke` or `full`.'),
    activity: kebabNameSchema
      .exactOptional()
      .describe('The activity of `contract/domain/activities/` the scenario walks, by its id.'),
    devices: z
      .record(z.string().regex(/^[A-Z]\+?$/), roleSchema)
      .superRefine((devices, context) => {
        const keys = Object.keys(devices)
        const groups = keys.filter((key) => key.endsWith(GROUP_MARK))
        const [group] = groups
        const notBefore =
          group === undefined
            ? undefined
            : keys
                .filter((key) => key !== group && letterOf(key) >= letterOf(group))
                .toSorted()
                .at(0)

        if (groups.length > 1) {
          context.addIssue({
            code: 'custom',
            message: `one group of devices at most: ${groups.join(', ')}`,
          })
        } else if (group !== undefined && notBefore !== undefined) {
          context.addIssue({
            code: 'custom',
            message: `the group ${group} comes after every other letter of the cast: ${notBefore} is not before it`,
          })
        }
      })
      .describe(
        "A letter per browser, each with the role it acts as; the last may be a group (`D+`). This schema holds a key's form; the loader and the check hold the group. See the rule `scenario-format`.",
      ),
    where: z.string().describe('Where the scenario starts, with bracket references.'),
    data: z
      .record(z.string(), z.string())
      .describe('The test data by name: `generate` or a fixed value.'),
    scenario: z.string().describe('The scenario in one sentence.'),
    steps: z.array(z.string()).min(1).describe('The steps, with bracket references.'),
    expected: z.array(z.string()).min(1).describe('The expected results, with bracket references.'),
  })
  .describe('One end-to-end scenario.')

export type Scenario = z.infer<typeof scenarioSchema>
