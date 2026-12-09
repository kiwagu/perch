/**
 * The invariants of the platform (`platform.invariants`), each a rule said once: kept by several
 * actions, each naming it under the code it refuses with, alone or among several; or, with
 * `system: true`, kept by the platform itself, with no code and no action naming it. Its rule
 * writes each number it declares under `values` as `{name}`. The rules that hold them: an
 * invariant says exactly one of `refuses` and `system`, at the invariant; each invariant an action
 * names exists, refuses with a code, and that code is the one it is named under, all at that code;
 * an invariant with `refuses` that no action names is refused, at the invariant; a placeholder of a
 * rule names a value of its invariant, and a brace stands in a placeholder alone, at the rule; a
 * value the rule never names, and one emitted under the name another value has (`window` beside
 * `windowMs`), is refused, at the value.
 */

import { codeEntriesOf, emittedName, invariantActions, PLACEHOLDER, type Problem } from '../files'

import { type Contract, has, locate } from './contract'

export function invariantsProblems(contract: Contract): Problem[] {
  const { platform } = contract.screens
  const inScreens = locate(contract.screens)
  const invariants = platform.invariants ?? {}

  return [
    ...Object.entries(invariants).flatMap(([name, invariant]) => {
      const at = ['platform', 'invariants', name]

      if (invariant.system === true) {
        return invariant.refuses === undefined
          ? []
          : [
              inScreens(
                at,
                'a system invariant refuses with no code: drop refuses, or drop system and name it in the actions that refuse by it',
              ),
            ]
      }

      return invariant.refuses === undefined
        ? [
            inScreens(
              at,
              'an invariant names the code it refuses with (refuses: <code>), or says system: true when the platform keeps it with no action refusing by it',
            ),
          ]
        : []
    }),
    ...Object.entries(platform.actions).flatMap(([name, action]) =>
      codeEntriesOf(action.codes).flatMap(({ code, at, invariants: named }) =>
        named.flatMap((invariant) => {
          const here = ['platform', 'actions', name, 'codes', at]
          const declared = has(invariants, invariant) ? invariants[invariant] : undefined

          if (declared === undefined) {
            return [inScreens(here, `"${invariant}" is no invariant of platform.invariants`)]
          }

          if (declared.system === true) {
            return [
              inScreens(
                here,
                `the invariant "${invariant}" is kept by the platform and refuses with no code, so no action names it`,
              ),
            ]
          }

          return declared.refuses === undefined || declared.refuses === code
            ? []
            : [
                inScreens(
                  here,
                  `the invariant "${invariant}" refuses with "${declared.refuses}", so an action names it under that code, not under "${code}"`,
                ),
              ]
        }),
      ),
    ),
    ...Object.entries(invariantActions(platform)).flatMap(([name, actions]) =>
      actions.length > 0 ||
      invariants[name]?.refuses === undefined ||
      invariants[name]?.system === true
        ? []
        : [
            inScreens(
              ['platform', 'invariants', name],
              `no action names the invariant "${name}": an action that keeps it names it under the code it refuses with, \`${invariants[name]?.refuses}: { invariant: ${name} }\``,
            ),
          ],
    ),
    ...Object.entries(invariants).flatMap(([name, { rule, values = {} }]) => {
      const named = new Set([...rule.matchAll(PLACEHOLDER)].map(([, value]) => value))

      const emitted = Object.entries(values).map(([value, stated]) => [
        value,
        emittedName(value, stated),
      ])

      return [
        ...(/[{}]/.test(rule.replace(PLACEHOLDER, ''))
          ? [
              inScreens(
                ['platform', 'invariants', name, 'rule'],
                'a brace that is no placeholder: write each value as "{name}", and the rest without braces',
              ),
            ]
          : []),
        ...emitted.flatMap(([value, as], index) => {
          const earlier = emitted.slice(0, index).find(([, other]) => other === as)

          return earlier === undefined
            ? []
            : [
                inScreens(
                  ['platform', 'invariants', name, 'values', value ?? ''],
                  `"${earlier[0]}" and "${value}" of "${name}" are both emitted as "${as}": rename one`,
                ),
              ]
        }),
        ...[...named]
          .filter((value) => value === undefined || !Object.hasOwn(values, value))
          .map((value) =>
            inScreens(
              ['platform', 'invariants', name, 'rule'],
              `"{${value ?? ''}}" names no value of "${name}": declare it under its values, or write the text without braces`,
            ),
          ),
        ...Object.keys(values)
          .filter((value) => !named.has(value))
          .map((value) =>
            inScreens(
              ['platform', 'invariants', name, 'values', value],
              `the rule of "${name}" never names it: write "{${value}}" where the rule states it`,
            ),
          ),
      ]
    }),
  ]
}
