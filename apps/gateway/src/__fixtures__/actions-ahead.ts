/**
 * The platform actions a branch's contract declares otherwise than the branch's base, for the specs
 * that hold the gateway to the platform's actions. On a branch the pre-commit hook sets
 * `CONTRACT_AHEAD=1` and names the branch's merge base with `main` (`CONTRACT_AHEAD_BASE`): a
 * business commit may declare or change an action before the gateway follows it, as the web app's
 * routes wait for a binding declared ahead of them. In that mode an action the base did not declare
 * (`added`) may wait for its binding; one declared otherwise than at the base (`changed`: its
 * params, the values they bind and those values' resolved constraints, its codes, its roles, its
 * paging) may lag in its procedure; one the base declared and the contract no longer does
 * (`removed`) may still be served. On `main` and in `bun run check` (no ahead mode) all three are
 * empty: every action is held exactly to the contract now.
 */

import { type Contract, contractAt, parameterValueOf } from '@workspace/ui-contract'

export interface ActionsAheadInput {
  /** The contract now. */
  readonly contract: Contract
  /** The repository whose base the hook names. */
  readonly root: string
  /** The variables of the spec's process, `process.env`. */
  readonly env: Readonly<Record<string, string | undefined>>
}

/** The actions the contract now declares otherwise than the base, by how. */
export interface Ahead {
  readonly added: ReadonlySet<string>
  readonly changed: ReadonlySet<string>
  readonly removed: ReadonlySet<string>
}

const NONE: Ahead = { added: new Set(), changed: new Set(), removed: new Set() }

/**
 * What `contract` declares of `action` that the gateway's binding of it follows: each param's
 * value, whether it is optional and the constraints it resolves to, the codes, the roles and the
 * paging; not the descriptions.
 */
function declarationOf(action: string, contract: Contract): string {
  const { platform } = contract.screens
  const declared = platform.actions[action]
  const params = Object.entries(declared?.params ?? {}).map(([name, param]) => [
    name,
    param.value,
    param.optional === true,
    parameterValueOf(`platform.${action}`, name, platform, contract.model),
  ])

  return JSON.stringify([
    params,
    Object.keys(declared?.codes ?? {}).sort(),
    [...(declared?.roles ?? [])].sort(),
    declared?.paged ?? null,
  ])
}

/**
 * The actions `contract` declares otherwise than the contract at the branch's base, in the ahead
 * mode with a base named; none otherwise. A base whose commit has no contract declared nothing; a
 * base that names no commit, or whose contract does not load, throws.
 */
export function actionsAhead({ contract, root, env }: ActionsAheadInput): Ahead {
  const base = env['CONTRACT_AHEAD_BASE']

  if (env['CONTRACT_AHEAD'] !== '1' || base === undefined || base === '') {
    return NONE
  }

  const atBase = contractAt(base, root)
  const before = 'missing' in atBase ? undefined : atBase
  const was = new Set(before === undefined ? [] : Object.keys(before.screens.platform.actions))
  const now = Object.keys(contract.screens.platform.actions)

  return {
    added: new Set(now.filter((action) => !was.has(action))),
    changed: new Set(
      now.filter(
        (action) =>
          before !== undefined &&
          was.has(action) &&
          declarationOf(action, before) !== declarationOf(action, contract),
      ),
    ),
    removed: new Set([...was].filter((action) => !now.includes(action))),
  }
}
