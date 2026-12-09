/**
 * What a platform action answers: its outcome lines, the condition each of its codes answers on,
 * and the invariants several actions keep, each said once.
 */

import type { ReferenceRule } from '../rule'

const actionOutcomes: ReferenceRule = {
  id: 'action-outcomes',
  title: 'What an action answers: its outcomes, its codes and the invariants',
  text: [
    'A platform action says what it answers in two places. Its `result` is what holds once it runs: one outcome, or a list of outcome lines, the plain success first, then each other outcome under its own condition (`with the second factor on: asks for a code and signs no device in`). Its `codes` map each code a failure shows to when it answers: a condition, as the server judges it when the request is admitted (`invalid-code: the code is wrong or used up`), or the invariants it refuses for, rules several actions keep, each said once under `platform.invariants`: `{ invariant: <name> }`, or `{ invariant: [<name>, <name>] }` for two or more, each once, with `condition: <text>` beside them for a cause of the code that is no invariant (`rate-limited: { invariant: [failed-sign-ins, address-mails], condition: a fourth change by the account within a quarter of an hour }`). Each outcome line, a `result` of one string included, each condition and each rule keeps 200 characters, the budget of a description (`behaviourTextsProblems`). A contract before version 6 may write the older forms, `codes` as a list of their names, which says no condition, and a longer `result` of one string; from version 6 the check refuses both (`actionFormsProblems`, `behaviourTextsProblems`).',
    "An invariant, `platform.invariants.<name>`, writes its `rule` and the code it `refuses` with. A rule the platform keeps by itself, which no action refuses by (what a connection is sent, what a replayed command may undo), writes `system: true` in place of `refuses`, and no action names it:\n\n```yaml\ninvariants:\n  rows-converge:\n    rule: After a write, each open connection holds what its member may read.\n    system: true\n```\n\nA rule that states a number (a limit, a window) declares it under `values`, by a camelCase name, as a count (`limit: 10`) or a duration in one unit (`window: { minutes: 15 }`), and writes it as `{name}` where it says it: `{limit} wrong passwords within {window}`. So a number is said once, and the manifest carries the rule with each value written in (a count as digits, a duration as `15 minutes`) and the values beside it; the engine emits them for code to name (`CONTRACT_INVARIANTS`, see the rule `terms`). An action names it under that code, alone or among others, and nowhere else: the engine derives the actions an invariant limits (`invariantActions`), by name, and the manifest carries them under the invariant as `actions`. `contract:check` holds them (`invariantsProblems`): an invariant says exactly one of `refuses` and `system`, at the invariant; each invariant an action names exists, refuses with a code (a system invariant is named by none), and that code is the one it is named under, all at that code; an invariant with `refuses` that no action names is refused, at the invariant; a `{name}` of a rule names one of its values and a brace stands in a `{name}` alone, at the rule, and a value the rule never names, or one code would read by another value's name (a duration `window` is `windowMs`), is refused, at the value. The vocabulary's Codes table keeps what each code means to the user; the rule behind a refusal is its invariant's.",
    'The hand-over diff lists each outcome line as `result: <line>`, by its position when there are several (`result #2: <line>`, so a reorder shows), each code as `code <code>: "<condition>"`, `code <code>: invariant <name>`, `code <code>: invariant <name>, <name>`, or, with a condition beside them, `code <code>: invariant <name>; "<condition>"` (the condition quoted, so a text never reads as the invariants a code names), and each invariant as `invariant lines added in <name>` and `invariant lines removed in <name>`, its `rule: <text>` with its values written in, `refuses <code>` (or `kept by the platform` for a system invariant) and each value as `value <name>: <value>`, so a changed number shows on its own line.',
  ].join('\n\n'),
  keys: [
    'platform.actions.<name>.result',
    'platform.actions.<name>.codes',
    'platform.invariants',
    'platform.invariants.<name>',
    'manifest.platform.invariants.<name>.actions',
  ],
}

/** The rules of what a platform action answers. */
export const ANSWER_RULES: readonly ReferenceRule[] = [actionOutcomes]
