import { describe, expect, it } from 'vitest'

import {
  type BuildGraph,
  boundaryProblems,
  protectedModules,
  workerProblems,
} from './boundary-graph'
import {
  CONSOLE_RULES,
  consoleBoundary,
  consoleModulesOf,
  pageOf,
  precachedOf,
} from './console-boundary'

/** Where the app's sources and packages are in the fixture graphs. */
const SRC = '/app/apps/web/src'
const MAIN = `${SRC}/main.tsx`
const MODULES = `${SRC}/modules.ts`
const BROWSER = `${SRC}/composition/browser.ts`
const CATALOGS = `${SRC}/platform/catalogs.ts`
const PAGES = `${SRC}/composition/console-pages.ts`
const USERS = `${SRC}/composition/console-users.ts`
const ACCOUNT = `${SRC}/composition/console-account.ts`
const API = `${SRC}/composition/accounts-api.ts`
const PORT = `${SRC}/platform/accounts.port.ts`
const MODULE = `${SRC}/features/console/console.module.ts`
const SERVICE = `${SRC}/features/console/application/accounts.service.ts`
const SEARCH = `${SRC}/features/console/domain/account-search.entity.ts`
const USERS_PAGE = `${SRC}/features/console/presentation/pages/users/users.container.tsx`
const ACCOUNT_PAGE = `${SRC}/features/console/presentation/pages/account/account.container.tsx`
const TEXTS = `${SRC}/features/console/presentation/console-texts.tsx`
const CONSOLE_EN = `${SRC}/features/console/presentation/i18n/console.en.json`
const CONSOLE_ES = `${SRC}/features/console/presentation/i18n/console.es.json`
const SETTINGS = `${SRC}/features/user/presentation/pages/settings/settings.container.tsx`
const SHARED = `${SRC}/platform/shared.ts`
const APP_ES = `${SRC}/platform/i18n/app.es.json`
const ORPC_CLIENT =
  '/app/node_modules/.bun/@orpc+client@1.17.3/node_modules/@orpc/client/dist/index.mjs'
const ORPC_SHARED =
  '/app/node_modules/.bun/@orpc+shared@1.17.3/node_modules/@orpc/shared/dist/index.mjs'
const RPC = '/app/packages/rpc/src/accounts.ts'
const CODES = '/app/packages/rpc/src/codes.ts'

/** Each module's static and dynamic imports, its importers derived. */
type Imports = Readonly<Record<string, { readonly static?: string[]; readonly dynamic?: string[] }>>

/** The modules of a build that keeps the boundary: the console behind its two loaders, settings a lazy route. */
const MODULE_IMPORTS: Imports = {
  [MAIN]: { static: [MODULES, CATALOGS], dynamic: [BROWSER] },
  [MODULES]: { static: [PAGES, MODULE], dynamic: [SETTINGS] },
  [BROWSER]: { static: [PAGES, SHARED] },
  [CATALOGS]: { dynamic: [APP_ES] },
  [PAGES]: { dynamic: [USERS, ACCOUNT] },
  [USERS]: { static: [USERS_PAGE, API] },
  [ACCOUNT]: { static: [ACCOUNT_PAGE, API] },
  [API]: { static: [ORPC_CLIENT, RPC, PORT] },
  [ORPC_CLIENT]: { static: [ORPC_SHARED] },
  [MODULE]: { static: [SERVICE, SEARCH, PORT] },
  [PORT]: { static: [CODES] },
  [USERS_PAGE]: { static: [TEXTS, SERVICE] },
  [ACCOUNT_PAGE]: { static: [TEXTS, SERVICE] },
  [TEXTS]: { static: [CONSOLE_EN, CONSOLE_ES] },
  [SETTINGS]: { static: [SHARED] },
}

/** The graph of `imports`, each module's importers read from them. */
function modulesOf(imports: Imports): BuildGraph['modules'] {
  const ids = new Set([
    ...Object.keys(imports),
    ...Object.values(imports).flatMap((each) => [...(each.static ?? []), ...(each.dynamic ?? [])]),
  ])

  return new Map(
    [...ids].map((id) => [
      id,
      {
        imports: imports[id]?.static ?? [],
        dynamicImports: imports[id]?.dynamic ?? [],
        importers: Object.keys(imports).filter((from) => imports[from]?.static?.includes(id)),
        dynamicImporters: Object.keys(imports).filter((from) =>
          imports[from]?.dynamic?.includes(id),
        ),
      },
    ]),
  )
}

const FRAME = 'assets/first-frame-a.js'
const RUNTIME = 'assets/rolldown-runtime-r.js'
const BROWSER_CHUNK = 'assets/browser-b.js'
const ES_CHUNK = 'assets/app.es-e.js'
const SETTINGS_CHUNK = 'assets/settings.container-s.js'
const USERS_FACADE = 'assets/console-users-u.js'
const ACCOUNT_FACADE = 'assets/console-account-c.js'
const CONSOLE_CHUNK = 'assets/console-k.js'

/** A build that keeps the boundary, which the check passes: the console's chunks behind its two loaders, off the precache. */
function keptBuild(): BuildGraph {
  return {
    modules: modulesOf(MODULE_IMPORTS),
    chunks: [
      {
        file: FRAME,
        facade: MAIN,
        modules: [MAIN, MODULES, CATALOGS, PAGES, MODULE, SERVICE, SEARCH, PORT, CODES],
        imports: [RUNTIME],
        dynamicImports: [BROWSER_CHUNK, ES_CHUNK, SETTINGS_CHUNK, USERS_FACADE, ACCOUNT_FACADE],
      },
      { file: RUNTIME, facade: null, modules: [], imports: [], dynamicImports: [] },
      {
        file: BROWSER_CHUNK,
        facade: BROWSER,
        modules: [BROWSER, SHARED],
        imports: [FRAME],
        dynamicImports: [],
      },
      { file: ES_CHUNK, facade: APP_ES, modules: [APP_ES], imports: [], dynamicImports: [] },
      {
        file: SETTINGS_CHUNK,
        facade: SETTINGS,
        modules: [SETTINGS],
        imports: [BROWSER_CHUNK],
        dynamicImports: [],
      },
      {
        file: USERS_FACADE,
        facade: USERS,
        modules: [],
        imports: [CONSOLE_CHUNK],
        dynamicImports: [],
      },
      {
        file: ACCOUNT_FACADE,
        facade: ACCOUNT,
        modules: [],
        imports: [CONSOLE_CHUNK],
        dynamicImports: [],
      },
      {
        file: CONSOLE_CHUNK,
        facade: null,
        modules: [
          USERS,
          ACCOUNT,
          API,
          ORPC_CLIENT,
          ORPC_SHARED,
          RPC,
          USERS_PAGE,
          ACCOUNT_PAGE,
          TEXTS,
          CONSOLE_EN,
          CONSOLE_ES,
        ],
        imports: [FRAME],
        dynamicImports: [],
      },
    ],
    preloads: [
      { host: FRAME, file: USERS_FACADE, deps: [USERS_FACADE, CONSOLE_CHUNK] },
      { host: FRAME, file: ACCOUNT_FACADE, deps: [ACCOUNT_FACADE, CONSOLE_CHUNK] },
      { host: FRAME, file: SETTINGS_CHUNK, deps: [SETTINGS_CHUNK, BROWSER_CHUNK] },
      { host: FRAME, file: BROWSER_CHUNK, deps: [BROWSER_CHUNK] },
      { host: FRAME, file: ES_CHUNK, deps: [ES_CHUNK] },
    ],
    page: { scripts: [RUNTIME, FRAME], preloads: [], inline: 0 },
    precached: [FRAME, RUNTIME, BROWSER_CHUNK, ES_CHUNK, SETTINGS_CHUNK],
  }
}

/** The build that keeps the boundary, with `change` made to a copy of it. */
function changed(change: (graph: BuildGraph) => BuildGraph): BuildGraph {
  return change(keptBuild())
}

/** `graph` with the chunk `file` changed by `change`. */
function withChunk(
  graph: BuildGraph,
  file: string,
  change: (chunk: BuildGraph['chunks'][number]) => BuildGraph['chunks'][number],
): BuildGraph {
  return {
    ...graph,
    chunks: graph.chunks.map((chunk) => (chunk.file === file ? change(chunk) : chunk)),
  }
}

/** `graph` with a module of `from` importing `to` too. */
function withImport(graph: BuildGraph, from: string, to: string, kind: 'static' | 'dynamic') {
  const imports: Record<string, { static?: string[]; dynamic?: string[] }> = {}

  for (const [id, edges] of graph.modules) {
    imports[id] = { static: [...edges.imports], dynamic: [...edges.dynamicImports] }
  }

  const edges = imports[from] ?? {}

  imports[from] = {
    static: [...(edges.static ?? []), ...(kind === 'static' ? [to] : [])],
    dynamic: [...(edges.dynamic ?? []), ...(kind === 'dynamic' ? [to] : [])],
  }

  return { ...graph, modules: modulesOf(imports) }
}

const problemsOf = (graph: BuildGraph) => boundaryProblems(graph, CONSOLE_RULES)

describe('boundaryProblems', () => {
  it('passes a build that keeps the console behind its two loaders, off the precache', () => {
    expect(problemsOf(keptBuild())).toEqual([])
  })

  it("fails a second importer of a console's loader, dynamic or static (a)", () => {
    const dynamic = changed((graph) =>
      withChunk(withImport(graph, SETTINGS, USERS, 'dynamic'), SETTINGS_CHUNK, (chunk) => ({
        ...chunk,
        dynamicImports: [USERS_FACADE],
      })),
    )
    const fromStatic = changed((graph) => withImport(graph, MODULES, USERS, 'static'))

    expect(problemsOf(dynamic)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^\(a\) .*settings\.container\.tsx imports the console's loader .*console-users\.ts/,
        ),
      ]),
    )
    expect(problemsOf(fromStatic)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^\(a\) .*modules\.ts imports the console's loader .*console-users\.ts \(static\)/,
        ),
      ]),
    )
  })

  it.each([
    ['the entry', FRAME, 'page'],
    ["browser.ts's chunk", BROWSER_CHUNK, 'dynamic'],
    ['the selection of a language', ES_CHUNK, 'dynamic'],
    ['another lazy route', SETTINGS_CHUNK, 'dynamic'],
  ])('fails a protected module reached from %s (a)', (_, file, kind) => {
    const graph = changed((built) =>
      withChunk(built, file, (chunk) => ({ ...chunk, modules: [...chunk.modules, API] })),
    )

    expect(problemsOf(graph)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          new RegExp(
            `^\\(a\\) ${file} holds the console's .*accounts-api\\.ts, reached by ${kind}`,
          ),
        ),
      ]),
    )
  })

  it('fails a protected module an ordinary module imports as well, where that module is (a)', () => {
    const graph = changed((built) =>
      withChunk(withImport(built, SETTINGS, CONSOLE_EN, 'static'), SETTINGS_CHUNK, (chunk) => ({
        ...chunk,
        modules: [...chunk.modules, CONSOLE_EN],
      })),
    )

    expect(problemsOf(graph)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^\(a\) .*settings\.container-s\.js holds the console's .*console\.en\.json/,
        ),
      ]),
    )
  })

  it.each([
    [
      'an HTML modulepreload',
      (graph: BuildGraph) => ({
        ...graph,
        page: { ...graph.page, scripts: [...graph.page.scripts, CONSOLE_CHUNK] },
      }),
    ],
    [
      'an HTML preload',
      (graph: BuildGraph) => ({ ...graph, page: { ...graph.page, preloads: [CONSOLE_CHUNK] } }),
    ],
    [
      "a Vite import's preload list",
      (graph: BuildGraph) => ({
        ...graph,
        preloads: graph.preloads.map((preload) =>
          preload.file === SETTINGS_CHUNK
            ? { ...preload, deps: [...preload.deps, CONSOLE_CHUNK] }
            : preload,
        ),
      }),
    ],
  ])('fails a protected module reached only through %s (a, c)', (_, change) => {
    const problems = problemsOf(changed(change))

    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^\(a\) assets\/console-k\.js holds the console's .*, reached by (page|preload)/,
        ),
        expect.stringMatching(
          /^\(c\) assets\/console-k\.js is reached by (page|preload) but not precached/,
        ),
      ]),
    )
  })

  it('fails a script the page runs or preloads as one that is no chunk of the build, whatever its name, and an inline one: it cannot see what they import (a)', () => {
    const graph = changed((built) => ({
      ...built,
      page: {
        scripts: [...built.page.scripts, 'register.js', 'assets/extra.mjs', 'bootstrap'],
        preloads: [],
        inline: 2,
      },
    }))

    expect(problemsOf(graph)).toEqual([
      '(a) the page loads register.js, which is no chunk of the build: the check cannot see what it imports',
      '(a) the page loads assets/extra.mjs, which is no chunk of the build: the check cannot see what it imports',
      '(a) the page loads bootstrap, which is no chunk of the build: the check cannot see what it imports',
      '(a) the page holds 2 inline script(s): the check cannot see what they import',
    ])
  })

  it('fails, from the written page, a script with no suffix and a link that preloads one as a script (a)', () => {
    const graph = changed((built) => ({
      ...built,
      page: pageOf(
        [
          ...built.page.scripts.map((file) => `<script type="module" src="/${file}"></script>`),
          '<script type="module" src="/bootstrap"></script>',
          '<link rel="modulepreload" href="/assets/boot">',
          '<link rel="preload" as="script" href="/assets/run">',
          '<link rel="preload" as="font" href="/assets/inter">',
        ].join('\n'),
      ),
    }))

    expect(problemsOf(graph)).toEqual([
      '(a) the page loads bootstrap, which is no chunk of the build: the check cannot see what it imports',
      '(a) the page loads assets/boot, which is no chunk of the build: the check cannot see what it imports',
      '(a) the page loads assets/run, which is no chunk of the build: the check cannot see what it imports',
    ])
  })

  it("leaves the page's other files to the build: a stylesheet, a font, an icon", () => {
    const graph = changed((built) => ({
      ...built,
      page: {
        ...built.page,
        preloads: ['assets/first-frame-a.css', 'assets/inter-latin.woff2', 'icon.svg', 'data'],
      },
    }))

    expect(problemsOf(graph)).toEqual([])
  })

  it('fails a precached chunk holding a protected module, whatever its name (b)', () => {
    const graph = changed((built) => ({
      ...built,
      chunks: [
        ...built.chunks,
        {
          file: 'assets/shared-x.js',
          facade: null,
          modules: [RPC],
          imports: [],
          dynamicImports: [],
        },
      ],
      precached: [...built.precached, 'assets/shared-x.js'],
    }))

    expect(problemsOf(graph)).toEqual([
      expect.stringMatching(
        /^\(b\) the precached assets\/shared-x\.js holds the console's .*rpc\/src\/accounts\.ts/,
      ),
    ])
  })

  it('fails an excluded console chunk an ordinary route imports (c)', () => {
    const graph = changed((built) =>
      withChunk(built, SETTINGS_CHUNK, (chunk) => ({
        ...chunk,
        imports: [...chunk.imports, CONSOLE_CHUNK],
      })),
    )

    expect(problemsOf(graph)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^\(c\) assets\/console-k\.js is reached by static but not precached/,
        ),
      ]),
    )
  })

  it('treats the dependencies only protected modules use as protected', () => {
    const graph = keptBuild()
    const protectedSet = protectedModules(graph.modules, CONSOLE_RULES)

    expect(protectedSet.has(ORPC_SHARED)).toBe(true)
    expect(protectedSet.has(PORT)).toBe(false)
    expect(protectedSet.has(CODES)).toBe(false)
    expect(protectedSet.has(SERVICE)).toBe(false)
    expect(protectedSet.has(MODULE)).toBe(false)
  })
})

describe('consoleModulesOf', () => {
  it("keeps the modules the console's loaders alone reach, not one an ordinary page shares", () => {
    const modules = modulesOf(MODULE_IMPORTS)
    const graph = {
      getModuleIds: () => modules.keys(),
      getModuleInfo: (id: string) => {
        const found = modules.get(id)

        return found === undefined
          ? null
          : {
              isEntry: id === MAIN,
              importedIds: found.imports,
              dynamicallyImportedIds: found.dynamicImports,
              importers: found.importers,
              dynamicImporters: found.dynamicImporters,
            }
      },
    }

    expect([...consoleModulesOf(graph, CONSOLE_RULES)].sort()).toEqual(
      [
        ACCOUNT,
        ACCOUNT_PAGE,
        API,
        CONSOLE_EN,
        CONSOLE_ES,
        ORPC_CLIENT,
        ORPC_SHARED,
        RPC,
        TEXTS,
        USERS,
        USERS_PAGE,
      ].sort(),
    )
  })

  it('pulls no dependency in by itself, and matches nothing before the graph is read', () => {
    const { group } = consoleBoundary()

    expect(group).toMatchObject({ name: 'console', includeDependenciesRecursively: false })
    expect(group.test(USERS)).toBe(false)
  })
})

describe('workerProblems', () => {
  it("fails a worker bundle that holds a console module, which every device's worker would load", () => {
    expect(workerProblems([`${SRC}/worker/engine.ts`, API, SHARED], CONSOLE_RULES)).toEqual([
      `(a) a worker bundle holds the console's ${API}`,
    ])
  })

  it('passes a worker bundle of ordinary modules, and one holding only what the console allows', () => {
    expect(
      workerProblems([`${SRC}/worker/engine.ts`, SHARED, PORT, MODULE, CODES], CONSOLE_RULES),
    ).toEqual([])
  })
})

describe('pageOf', () => {
  it('names the files the page loads by their place in the build, its query and hash left out', () => {
    const page = pageOf(
      [
        '<script type="module" crossorigin src="/assets/first-frame-a.js?v=1"></script>',
        '<script type="module" src="./assets/rolldown-runtime-r.js#start"></script>',
        '<script src="/bootstrap"></script>',
        '<link rel="modulepreload" href="/assets/console-k.js?v=1">',
        "<link rel='preload' as='script' href='assets/settings-s.js'>",
        '<link rel="preload" as="font" href="/assets/inter-latin.woff2">',
        '<link rel="prefetch" href="/assets/later-l.js">',
        '<link rel="stylesheet" href="/assets/first-frame-a.css">',
        '<script src="https://cdn.example.test/elsewhere.js"></script>',
        '<SCRIPT>window.started = Date.now()</SCRIPT>',
        '<script type="module">\n</script>',
      ].join('\n'),
    )

    expect(page).toEqual({
      scripts: [
        'assets/first-frame-a.js',
        'assets/rolldown-runtime-r.js',
        'bootstrap',
        'assets/console-k.js',
        'assets/settings-s.js',
      ],
      preloads: ['assets/inter-latin.woff2', 'assets/later-l.js'],
      inline: 1,
    })
  })
})

describe('precachedOf', () => {
  it("names the service worker's files by their place in the build", () => {
    expect(
      precachedOf(
        'precacheAndRoute([{url:"assets/first-frame-a.js",revision:null},{url:"assets/b.js?v=2",revision:"1"}])',
      ),
    ).toEqual(['assets/first-frame-a.js', 'assets/b.js'])
  })
})
