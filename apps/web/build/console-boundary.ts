/**
 * The boundary of the operator console's code in the production build: its modules in one chunk
 * group of their own (`console-*.js`), which only the console's two page loaders reach, so no
 * other device's first frame, route or language ever loads it. The group's test is computed from
 * the module graph once the graph is known (`buildEnd`): the modules the loaders' targets reach,
 * less those the entries reach without passing through a target. A module both an ordinary page
 * and the console import stays out of the group, where the ordinary chunks hold it; the group pulls
 * no dependency of its own in (`includeDependenciesRecursively: false`), so a shared module is
 * never moved into the console's chunk for the ordinary chunks to import.
 */

import type { Plugin } from 'vite'

/** Where the console's code starts: the targets of its page loaders. */
export interface ConsoleRules {
  readonly loaders: RegExp
}

export const CONSOLE_RULES: ConsoleRules = {
  loaders: /[\\/]composition[\\/]console-(users|account)\.ts$/,
}

/** A group of Rolldown's code splitting, as the build's output takes it. */
export interface CodeSplittingGroup {
  readonly name: string
  readonly includeDependenciesRecursively: boolean
  readonly test: (id: string) => boolean
}

/** The graph's view a plugin is given at the end of the build. */
interface Graph {
  getModuleIds(): IterableIterator<string>
  getModuleInfo(id: string): {
    readonly isEntry: boolean
    readonly importedIds: readonly string[]
    readonly dynamicallyImportedIds: readonly string[]
  } | null
}

/** The modules `roots` reach in `graph`, a module `stop` names neither kept nor walked through. */
function reached(graph: Graph, roots: readonly string[], stop: (id: string) => boolean) {
  const seen = new Set<string>()
  const waiting = [...roots]

  for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
    if (seen.has(id) || stop(id)) {
      continue
    }

    seen.add(id)

    const info = graph.getModuleInfo(id)

    if (info !== null) {
      waiting.push(...info.importedIds, ...info.dynamicallyImportedIds)
    }
  }

  return seen
}

/** The console's modules in `graph`: reached from the loaders' targets alone. */
export function consoleModulesOf(graph: Graph, rules: ConsoleRules): ReadonlySet<string> {
  const ids = [...graph.getModuleIds()]
  const targets = ids.filter((id) => rules.loaders.test(id))
  const entries = ids.filter((id) => graph.getModuleInfo(id)?.isEntry === true)
  const ordinary = reached(graph, entries, (id) => rules.loaders.test(id))

  return new Set([...reached(graph, targets, () => false)].filter((id) => !ordinary.has(id)))
}

/**
 * The plugin that reads the console's modules from the graph, and the chunk group it fills: the
 * group's test runs at chunking, after `buildEnd`.
 */
export function consoleBoundary(rules: ConsoleRules = CONSOLE_RULES): {
  readonly plugin: Plugin
  readonly group: CodeSplittingGroup
} {
  const consoleOnly = new Set<string>()

  return {
    plugin: {
      name: 'perch:console-boundary',
      apply: 'build',
      buildEnd() {
        consoleOnly.clear()

        for (const id of consoleModulesOf(this, rules)) {
          consoleOnly.add(id)
        }
      },
    },
    group: {
      name: 'console',
      includeDependenciesRecursively: false,
      test: (id) => consoleOnly.has(id),
    },
  }
}
