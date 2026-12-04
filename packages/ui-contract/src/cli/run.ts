/**
 * The contract tooling, run from the repository root.
 *
 *   ui-contract check [--current] [--sources [--ahead]] [--consumers [--tests=<dir>]]
 *     checks the contract files under `contract/` (the activities included, and every
 *     description they write against its budget) and the scenario files under
 *     `tests/e2e/scenarios/` against each other, by the rules of the version the contract
 *     declares (a version older than this engine's is said in one line; with `--current`, it
 *     is a problem); with `--sources`, then the anchors and codes of the web app and the UI kit
 *     against them (with `--ahead`, an anchor declared but not rendered yet is allowed: the
 *     contract runs ahead of the app on a branch); with `--consumers`, then the anchors, codes,
 *     states and values the e2e tests under `tests/e2e/src` (or `<dir>`) name as literals.
 *   ui-contract migrate [--write]
 *     prints each step that moves the contract from the version `platform.yaml` declares to
 *     the one this engine reads, `N -> N+1: <note>` with the files it changes and the work it
 *     leaves by hand; with `--write`, rewrites those files.
 *   ui-contract schemas
 *     writes the JSON Schemas of the contract files under `contract/` from their Zod sources.
 *   ui-contract schemas --check
 *     fails when a committed schema is missing or differs from its source.
 *   ui-contract manifest [--out <dir>]
 *     builds the UI manifest from the contract files and the scenarios and writes it,
 *     with its schema and the model's beside it, into `<dir>` (default `ui-manifest`,
 *     relative to the working directory; its last segment is `ui-manifest`). Runs from the
 *     root or any folder under it.
 *   ui-contract emit values|fields|terms --out <file>
 *     writes the module of plain data a layer below the contract reads into `<file>`, relative
 *     to the working directory: `values`, every value of the platform and every field of the
 *     model as the contract resolves it (`CONTRACT_VALUES`); `fields`, what the element of each
 *     field carries that the contract decides (`FIELD_FACTS`). The caller names the file; a
 *     contract that fails the contract check is not emitted. Runs from the root or any folder
 *     under it.
 *   ui-contract diff <ref> [--json]
 *     prints what the contract of the working tree adds, removes and renames against the
 *     contract at the git ref `<ref>` (all of it as added when the ref has no `contract/`),
 *     the codes and error fields of the anchors both hold, derived ones included, and the
 *     activities with the transitions changed in each: the hand-over block of a change, or the
 *     changes as JSON.
 *   ui-contract inflight
 *     loads the contract of `contract/trunk` and of every local area branch, named `<kind>/<area>`,
 *     a kind of work (feat, feature, fix, chore, docs, refactor, perf, test, build, ci) and one
 *     area joined by one slash, whatever the area, with this engine, reading the refs only, and
 *     prints each branch as OK or with the problems the rules find in it (a contract that does not
 *     load is its problem; a branch without `contract/` has none to break); exits 1 when any branch
 *     has one. A contract older than this engine passes while the engine reads that version. A
 *     branch with nothing unlanded (its tree is that of its one merge base with `main`) is left
 *     out, printed as such and not counted as checked.
 *   ui-contract coverage [--write | --check] [--json] [--unmarked] [--descriptions]
 *     prints the coverage block (the fields and actions of the model bound by anchors, the
 *     transitions of each activity its scenarios walk, the controls marked per module,
 *     anchors and scenarios per screen), writes it between the
 *     markers of `contract/COVERAGE.md`, fails when the block there is not what it would
 *     write (`--check`), prints the measure as JSON, lists the unmarked
 *     and the ignored controls as `file:line: <element>`, or lists the written descriptions
 *     the engine would say itself as `<anchor>: <description>`. A coverage-ignore marker it cannot
 *     apply, or that ignores no control, is printed as a problem, and nothing is written.
 *   ui-contract flow <screen> [--json]
 *     prints the flow of a screen, named by its id or its file, as every reader takes it:
 *     expanded from the shorter forms the file may author it in (a transition as its target,
 *     an effect by its name, a region by its pattern or its button) with the regions it leaves
 *     out derived, the config `createMachine` takes.
 *   ui-contract routes [--json]
 *     prints the routes of the screen files: the table (path, screen, guard, roles, history,
 *     params, search, file), one example link per binding (each path parameter from its
 *     `examples`, every search key at its default, written as the router writes a link:
 *     `/sample/thg_01hzx9k2`, `/things?view=read&page=1`), where each route is reached from
 *     (links, the flows' `navigate`, the activities' states) and the tree under `__root`;
 *     or all of it as JSON.
 */

import { check } from './check'
import { coverage } from './coverage'
import { diff } from './diff'
import { emit } from './emit'
import { flow } from './flow'
import { inflight } from './inflight'
import { manifest } from './manifest'
import { migrate } from './migrate'
import { routes } from './routes'
import { schemas } from './schemas'

function dispatch(argv: readonly string[]): number {
  const [command, ...rest] = argv

  switch (command) {
    case 'check':
      return check(rest)
    case 'migrate':
      return migrate(rest)
    case 'schemas':
      return schemas(rest)
    case 'manifest':
      return manifest(rest)
    case 'emit':
      return emit(rest)
    case 'diff':
      return diff(rest)
    case 'inflight':
      return inflight(rest)
    case 'coverage':
      return coverage(rest)
    case 'routes':
      return routes(rest)
    case 'flow':
      return flow(rest)
    default:
      console.error(
        'ui-contract: use "check [--current] [--sources [--ahead]] [--consumers [--tests=<dir>]]", "migrate [--write]", "schemas [--check]", "manifest [--out <dir>]", "emit values|fields|terms --out <file>", "diff <ref> [--json]", "inflight", "coverage [--write | --check] [--json] [--unmarked] [--descriptions]", "routes [--json]" or "flow <screen> [--json]"',
      )

      return 1
  }
}

/**
 * Runs the command `argv` names and returns its exit code. A command that cannot go on
 * throws; its message is printed and the exit code is 1.
 */
export function run(argv: readonly string[]): number {
  try {
    return dispatch(argv)
  } catch (error) {
    console.error(`ui-contract: ${error instanceof Error ? error.message : String(error)}`)

    return 1
  }
}
