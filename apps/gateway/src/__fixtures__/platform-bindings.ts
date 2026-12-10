/**
 * The one policy of the specs that hold the gateway to the platform's actions: which actions are
 * bound how (`bindingProblems`), and which procedures the checks of their inputs, codes, roles and
 * bounds compare (`procedureCases`), in the full mode and in the ahead mode of a branch
 * (`actions-ahead.ts`) alike.
 */

import { type Contract, parameterValueOf } from '@workspace/ui-contract'

import type { Ahead } from './actions-ahead'
import { ACTION_ROUTES, CLIENT_ONLY } from './platform-routes'
import { type Bound, boundsOf } from './platform-values'

export interface Bindings {
  /** The actions the contract declares now. */
  readonly declared: readonly string[]
  /** The actions a route serves. */
  readonly routes: readonly string[]
  /** The actions a procedure of the request-reply entry serves. */
  readonly procedures: readonly string[]
  /** The actions the client answers on its own. */
  readonly clientOnly: readonly string[]
  readonly ahead: Ahead
}

/**
 * What is wrong with the bindings: an action bound twice or more (in either mode); an action bound
 * nowhere, but in the ahead mode one the branch added; a binding that names no declared action,
 * whatever its kind, but in the ahead mode a procedure of an action the branch removed.
 */
export function bindingProblems(bindings: Bindings): readonly string[] {
  const { declared, routes, procedures, clientOnly, ahead } = bindings
  const kinds = [
    { kind: 'route', actions: routes },
    { kind: 'procedure', actions: procedures },
    { kind: "client's own", actions: clientOnly },
  ]
  const problems: string[] = []

  for (const action of declared) {
    const bound = kinds.filter(({ actions }) => actions.includes(action)).map(({ kind }) => kind)

    if (bound.length > 1) {
      problems.push(`${action} is bound ${bound.length} times: ${bound.join(', ')}`)
    }

    if (bound.length === 0 && !ahead.added.has(action)) {
      problems.push(`${action} is bound nowhere`)
    }
  }

  for (const { kind, actions } of kinds) {
    for (const action of actions) {
      if (!declared.includes(action) && !(kind === 'procedure' && ahead.removed.has(action))) {
        problems.push(`a ${kind} binds ${action}, which the contract does not declare`)
      }
    }
  }

  return problems
}

/** A bound of a procedure's param, as check 6 asks it on both sides. */
export interface BoundProbe {
  readonly action: string
  readonly param: string
  /** The value the param refers to, or its own name. */
  readonly ref: string
  readonly limit: Bound
}

/** The procedures the checks compare, and the bounds of their params they probe. */
export interface ProcedureCases {
  readonly actions: readonly string[]
  readonly probes: readonly BoundProbe[]
}

/**
 * What the checks of the procedures register, from `contract` (the working tree's) alone: the
 * declared actions no route and no client's own entry binds, less, in the ahead mode, those the
 * branch added or changed; and the text bounds of those actions' params. A bound whose sample no
 * fixture can build (`boundsOf` throws) throws here, never for an action left out.
 */
export function procedureCases(contract: Contract, ahead: Ahead): ProcedureCases {
  const { platform } = contract.screens
  const actions = Object.keys(platform.actions).filter(
    (action) =>
      !Object.hasOwn(ACTION_ROUTES, action) &&
      !CLIENT_ONLY.includes(action) &&
      !ahead.added.has(action) &&
      !ahead.changed.has(action),
  )
  const probes = actions.flatMap((action) =>
    Object.entries(platform.actions[action]?.params ?? {}).flatMap(([param, declared]) => {
      const ref = declared.value ?? param
      const value = parameterValueOf(`platform.${action}`, param, platform, contract.model)

      return boundsOf(ref, value).map((limit) => ({ action, param, ref, limit }))
    }),
  )

  return { actions, probes }
}
