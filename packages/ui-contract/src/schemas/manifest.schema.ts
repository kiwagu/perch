/**
 * `ui-manifest/manifest.json`, the published contract built from the contract folder (the
 * vocabulary, the screen files, the platform file, the activities and the model) and the
 * scenario files of `tests/e2e/scenarios/`: the vocabulary as tables with instructions for an
 * agent, the platform's composites among them, the screens verbatim with an example link on
 * each binding, every declared anchor with its screen (a field's composite opt-in and the
 * anchors a composite derives marked so, a text field with the value it takes), the platform, the
 * activities verbatim, the scenarios parsed and the model, the platform's values and the model's
 * fields with the default length taken, which the contract section names, and the text of each
 * rule of the engine that the manifest or its schema names.
 */

import { z } from '@workspace/zod'

import { FIELD_STATES } from '../anchors'
import {
  anchorSchema,
  baseAnchorSchema,
  codeSchema,
  errorFieldSchema,
  kebabNameSchema,
  roleSchema,
  screenNameSchema,
  stateSchema,
} from '../names.schema'
import { scenarioSchema } from '../scenarios'

import { activitySchema } from './activity.schema'
import { flatJsonSchema } from './flat-json-schema'
import {
  anchorBindingSchema,
  asksSchema,
  bindingSchema,
  derivedFromSchema,
  leavesSchema,
  platformActionNameSchema,
  platformDefaultsSchema,
  platformInvariantSchema,
  platformSchema,
  resolvedValueSchema,
  screenSchema,
  withEntrySchema,
} from './screens-schema'
import { termsFileSchema } from './terms.schema'

/** A table of the vocabulary: its key, then what the key means. */
const tableOf = (key: z.ZodString, meaning: string, what: string) =>
  z.record(key, z.string().describe(meaning)).describe(what)

const instructionsSchema = z
  .strictObject({
    readiness: z.string().min(1).describe('When a page is ready for a test to act on it.'),
    language: z.string().min(1).describe('Which language the page speaks, and what to assert.'),
    session: z.string().min(1).describe('How a scenario starts and makes its accounts.'),
    screenMap: z.string().min(1).describe('How to read `screens` and the fields of an anchor.'),
    bindings: z.string().min(1).describe('Where each kind of binding points.'),
    model: z.string().min(1).describe('How to read `model` and its `x-perch` keyword.'),
    notices: z.string().min(1).describe('How to find the notice an action raises.'),
    activities: z
      .string()
      .min(1)
      .describe('How to read `activities`, the machines of visits to screens.'),
    scenarios: z.string().min(1).describe('How to read `scenarios` and their bracket references.'),
    gaps: z.string().min(1).describe('What to do when the contract cannot say what a build needs.'),
  })
  .describe('Prose instructions for an agent that drives the application.')

const contractSchema = z
  .strictObject({
    version: z.int().min(1).describe('The version of the contract format the contract declares.'),
    defaults: platformDefaultsSchema
      .optional()
      .describe(
        "From version 6, what a value takes where it writes nothing of its own; the platform's values, the model and every field's value here carry it already. See the rule `declared-values`.",
      ),
    idAttribute: z.literal('data-testid').describe('The attribute that carries an anchor.'),
    idPattern: z.string().min(1).describe('The regular expression every rendered anchor matches.'),
    kinds: tableOf(kebabNameSchema, 'What an element of the kind is.', 'The kinds of anchors.'),
    derivedSuffixes: tableOf(
      kebabNameSchema,
      'The part of a composite the suffix marks.',
      'The suffixes of derived anchors: `<anchor>.<suffix>`.',
    ),
    derivedParts: z
      .record(
        kebabNameSchema,
        z
          .strictObject({
            kind: kebabNameSchema.describe('The kind of the part: the last word of its suffix.'),
            description: z
              .string()
              .describe('What the part is: the meaning of its suffix in the vocabulary.'),
            values: tableOf(
              z.string(),
              'What the part says while it carries the value.',
              'The data-value values the suffix itself defines, never rows of `choiceValues`.',
            ).optional(),
          })
          .describe('The part a derived suffix marks.'),
      )
      .describe(
        'Each derived suffix with the part it marks: its kind, its meaning and, when the suffix defines them, its data-value values (a `visibility-button`: `show`, `hide`).',
      ),
    attributes: tableOf(
      z.string(),
      '`<on>: <meaning>`: the elements that carry it, then what it holds.',
      'The attributes an anchored element or the page carries.',
    ),
    appStateAnchor: anchorSchema.describe('The anchor of the readiness line of the app.'),
    appStates: tableOf(stateSchema, 'What the state means.', 'The data-state values of the app.'),
    readyValue: stateSchema.describe('The app state in which a test may start.'),
    containerStates: tableOf(
      stateSchema,
      'What the state means.',
      'The data-state values of a list, a section or a page status.',
    ),
    rowStates: tableOf(
      stateSchema,
      '`<where>: <meaning>`: the anchor that takes it, then what it means.',
      'The data-state values of an item.',
    ),
    codes: tableOf(
      codeSchema,
      '`<where>: <meaning>`: the anchors that carry it, then what it means.',
      'The data-code values: what a message, error, toast or dialog says.',
    ),
    choiceValues: z
      .record(
        z.string(),
        tableOf(z.string(), 'What the value chooses.', 'The values the anchor carries.'),
      )
      .describe(
        'The data-value values by anchor; a value that starts with `^` is a pattern of values.',
      ),
    roles: tableOf(roleSchema, 'Who acts in the role.', 'The roles a device acts as.'),
    screenNames: tableOf(
      screenNameSchema,
      'The screen and its route.',
      'The screen names an anchor starts with.',
    ),
    reserved: z
      .array(baseAnchorSchema)
      .describe('The anchors the shell owns; a feature never declares them.'),
    composites: tableOf(
      kebabNameSchema,
      'What the composite is for.',
      'The composites the platform declares once, derived into the screens whose field opts in; the declaration itself is under `platform.composites`.',
    ),
    fieldStates: tableOf(
      z.string(),
      'What the state of a field means.',
      'The data-state values of a field that holds input; `unsaved` and `saved`.',
    ),
    pageHelper: z
      .literal('__perch.ui')
      .describe('Where development and e2e builds install the page helper on `window`.'),
    instructions: instructionsSchema,
  })
  .describe('The vocabulary of the contract, with instructions for an agent.')

const idSchema = z
  .strictObject({
    kind: kebabNameSchema.describe('The kind of the anchor.'),
    screen: screenNameSchema.describe('The id of the screen that declares the anchor.'),
    binding: anchorBindingSchema.optional(),
    codes: z.array(codeSchema).optional().describe('The data-code values the element carries.'),
    ranked: z
      .literal(true)
      .optional()
      .describe(
        'The message shows one of its codes: of those raised before it shows, the first in the order of `codes`; the others go with it, and a clear of it, in any flow, takes away every code raised before it.',
      ),
    fields: z
      .record(codeSchema, errorFieldSchema)
      .optional()
      .describe(
        "An error's codes, each with the field it concerns, or `form`, the form as a whole.",
      ),
    dataId: z.string().optional().describe('What the data-id of the element holds.'),
    dataValue: z
      .boolean()
      .optional()
      .describe('The element, or its derived options, carry a data-value of the choice values.'),
    states: z.array(stateSchema).optional().describe('The data-state values the element takes.'),
    derived: z
      .array(kebabNameSchema)
      .optional()
      .describe('The derived suffixes the element renders.'),
    roles: z
      .array(roleSchema)
      .optional()
      .describe("The roles that see the element, among those its screen's bindings serve."),
    own: z.boolean().optional().describe('Shown to a member only on the entries it owns.'),
    entry: z
      .record(z.string(), z.array(z.string()))
      .optional()
      .describe(
        'Shown only on the entries whose row holds one of these values in each field named. See the rule `entry-conditions`.',
      ),
    with: z
      .array(withEntrySchema)
      .optional()
      .describe(
        'It renders only while each of these renders (an anchor, or one showing these codes).',
      ),
    without: z
      .array(withEntrySchema)
      .optional()
      .describe(
        'It renders only while none of these renders (an anchor, or one showing these codes).',
      ),
    asks: asksSchema.optional(),
    leaves: leavesSchema.optional(),
    composite: kebabNameSchema
      .optional()
      .describe(
        'The platform composite the secret input opts into (`platform.composites.<name>`): its list and items are anchors of the same screen, each marked `derivedFrom`.',
      ),
    derivedFrom: derivedFromSchema.optional(),
    fieldStates: z
      .array(z.enum(FIELD_STATES))
      .optional()
      .describe('The data-state values the field takes about its input, `unsaved` and `saved`.'),
    holdsInput: z
      .boolean()
      .optional()
      .describe(
        'The field holds input: the app is to ask before a leave that would lose what is typed into it.',
      ),
    marksState: z
      .literal(false)
      .optional()
      .describe(
        'The field shows no state colour: the app leaves its border uncoloured; its `fieldStates` still hold.',
      ),
    secret: z
      .literal(true)
      .optional()
      .describe(
        'The field holds a secret (a password): it never leaves the page but in the request of the action that takes it, never in an address.',
      ),
    required: z
      .literal(true)
      .optional()
      .describe(
        'The field must be filled: while it is empty, a press that sends its form is stopped before the flow, so nothing is sent and the flow shows no new code. See the rule `required-field`.',
      ),
    value: resolvedValueSchema
      .optional()
      .describe(
        'On an `input` or a `textarea`, the value the field takes, derived: the loosest of the values of its model binding and of the action parameters that take it. See the rule `declared-values`.',
      ),
  })
  .describe('One declared anchor, as a test looks it up.')

/** A screen as the manifest carries it: as written, each binding with its example link. */
const manifestScreenSchema = screenSchema.safeExtend({
  bindings: z
    .array(
      bindingSchema.extend({
        example: z
          .string()
          .min(1)
          .describe(
            'A deep link to the route with fake data, as the router writes it: each path parameter at its first example, every search key at its default (else its first enum value or example).',
          ),
      }),
    )
    .describe('The routes of the screen, each with its example link.'),
})

export const manifestSchema = z
  .strictObject({
    $schema: z
      .string()
      .optional()
      .describe('The JSON Schema of the file: `./manifest.schema.json`.'),
    manifestVersion: z.literal(1).describe('The version of the manifest format.'),
    generatedAt: z.iso.datetime().describe('When the manifest was built, in ISO 8601.'),
    product: z
      .strictObject({
        name: z.string().min(1).describe('The product name.'),
        version: z.string().min(1).describe('The version of the root package.json.'),
        commit: z
          .string()
          .regex(/^[0-9a-f]{40}$/)
          .nullable()
          .describe('The commit the manifest was built from, or null outside git.'),
      })
      .describe('The product the manifest describes.'),
    contract: contractSchema,
    terms: termsFileSchema
      .optional()
      .describe(
        "`contract/domain/terms.yaml`, verbatim, when the contract writes it: the contexts, the platform's terms and the roles. See the rule `terms`.",
      ),
    screens: z
      .array(manifestScreenSchema)
      .describe(
        'The screens of `contract/domain/screens/`, verbatim: routes with their example links, anchors, flows.',
      ),
    routeParams: z
      .record(z.string(), flatJsonSchema)
      .describe('The path parameters by route path, for the routes that have any.'),
    ids: z
      .record(baseAnchorSchema, idSchema)
      .describe('Every declared anchor by name; a derived one is its base plus a suffix.'),
    platform: platformSchema
      .extend({
        invariants: z
          .record(
            kebabNameSchema,
            platformInvariantSchema.extend({
              rule: z
                .string()
                .min(1)
                .describe(
                  'Derived: the rule as written, each `{name}` of its values written in. See the rule `action-outcomes`.',
                ),
              actions: z
                .array(platformActionNameSchema)
                .describe(
                  'Derived: the actions that name the invariant under the code it refuses with, in the order of the platform file; none for one the platform keeps. See the rule `action-outcomes`.',
                ),
            }),
          )
          .optional()
          .describe(
            'The invariants by name, each once: its rule with its values written in, the code it refuses with or `system`, its values and the actions it limits, derived. See the rule `action-outcomes`.',
          ),
      })
      .describe(
        'The platform section of `contract/domain/platform.yaml`, each value with its length resolved: the default taken where it names none (`contract.defaults`), a `null` left out.',
      ),
    activities: z
      .array(activitySchema)
      .describe(
        'The activities of `contract/domain/activities/`, verbatim: machines whose states are visits to screens.',
      ),
    scenarios: z
      .array(scenarioSchema)
      .describe(
        'The end-to-end scenarios, parsed from their files under `tests/e2e/scenarios/`: the id is the path of a file without `.md`.',
      ),
    model: z
      .record(z.string(), z.unknown().describe('A keyword of the model document.'))
      .describe(
        '`contract/domain/model.schema.json`: the data model as JSON Schema 2020-12, verbatim but each field that names no limit with the default length taken (`contract.defaults`).',
      ),
    rules: z
      .record(
        kebabNameSchema,
        z
          .strictObject({
            title: z.string().min(1).describe('The title of the rule.'),
            text: z
              .string()
              .min(1)
              .describe(
                'The rule as the reference writes it, ending with a line "Keys it concerns": its links point into the reference, which the manifest does not carry, so read each key by its name.',
              ),
          })
          .describe('One rule of the engine.'),
      )
      .describe(
        'The texts of the rules this manifest and its schema name by id, each id in backticks after "rule" or "rules"; the reference is not shipped. A rule only these texts name is not carried.',
      ),
  })
  .describe('The UI manifest: the contract of the application for tests and agents.')
