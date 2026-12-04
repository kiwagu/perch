/**
 * The kinds of work an area branch is named by, `<kind>/<area>`: the kinds the repository's
 * branch-name check allows, a spec at its root holding the two lists equal. A local branch named
 * `<kind>/<area>`, one of them and one area joined by one slash, whatever the area, is in flight
 * for `ui-contract inflight`, and so is `contract/trunk`; every other branch, `main` and
 * `experiment/*` among them, is not one.
 */
export const AREA_KINDS = [
  'feat',
  'feature',
  'fix',
  'chore',
  'docs',
  'refactor',
  'perf',
  'test',
  'build',
  'ci',
] as const
