import { describe, expect, it } from 'vitest'

import { CONSOLE_RULES, consoleBoundary, consoleModulesOf } from './console-boundary'

/** A module graph by each module's static and dynamic imports, the first module the entry. */
function graphOf(modules: Readonly<Record<string, { static?: string[]; dynamic?: string[] }>>) {
  const [entry] = Object.keys(modules)

  return {
    getModuleIds: () => Object.keys(modules)[Symbol.iterator](),
    getModuleInfo: (id: string) => {
      const found = modules[id]

      return found === undefined
        ? null
        : {
            isEntry: id === entry,
            importedIds: found.static ?? [],
            dynamicallyImportedIds: found.dynamic ?? [],
          }
    },
  }
}

const USERS = '/app/src/composition/console-users.ts'
const ACCOUNT = '/app/src/composition/console-account.ts'

describe('consoleModulesOf', () => {
  it("keeps the modules the console's loaders alone reach, not one an ordinary page shares", () => {
    const graph = graphOf({
      '/app/src/main.tsx': { static: ['/app/src/modules.ts'] },
      '/app/src/modules.ts': {
        static: ['/app/src/composition/console-pages.ts', '/app/src/shared.ts'],
        dynamic: ['/app/src/settings.tsx'],
      },
      '/app/src/composition/console-pages.ts': { dynamic: [USERS, ACCOUNT] },
      [USERS]: { static: ['/app/src/users.container.tsx', '/app/src/accounts-api.ts'] },
      [ACCOUNT]: { static: ['/app/src/account.container.tsx', '/app/src/accounts-api.ts'] },
      '/app/src/users.container.tsx': { static: ['/app/src/shared.ts'] },
      '/app/src/account.container.tsx': {},
      '/app/src/accounts-api.ts': {},
      '/app/src/settings.tsx': { static: ['/app/src/shared.ts'] },
      '/app/src/shared.ts': {},
    })

    expect([...consoleModulesOf(graph, CONSOLE_RULES)].sort()).toEqual(
      [
        ACCOUNT,
        USERS,
        '/app/src/account.container.tsx',
        '/app/src/accounts-api.ts',
        '/app/src/users.container.tsx',
      ].sort(),
    )
  })

  it('pulls no dependency in by itself, and matches nothing before the graph is read', () => {
    const { group } = consoleBoundary()

    expect(group).toMatchObject({ name: 'console', includeDependenciesRecursively: false })
    expect(group.test(USERS)).toBe(false)
  })
})
