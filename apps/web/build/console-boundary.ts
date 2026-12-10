/**
 * The boundary of the operator console's code in the production build. Its modules are one chunk
 * group of their own (`console-*.js`), which only the console's two page loaders reach: the group's
 * test is computed from the module graph once it is known (`buildEnd`), the modules the loaders'
 * targets reach less those the entries reach without passing through a target, and the group pulls
 * no dependency in by itself (`includeDependenciesRecursively: false`), so a module an ordinary
 * page shares never moves into the console's chunk for the ordinary chunks to import.
 *
 * A production build is then checked once the service worker's precache is written
 * (`closeBundle`, after the PWA plugin): the PROTECTED modules (named by `rules.protected`, less
 * the allowlist, plus every module only protected modules import) must sit in no chunk an ordinary
 * load path reaches or preloads (a), in no precached chunk (b), and no chunk an ordinary path
 * reaches may be left out of the precache (c). The ordinary paths start at the page's scripts and
 * preloads and follow every chunk's static imports, every dynamic import but the console's two
 * loader edges, and the preload list Vite emits for each dynamic import it follows.
 */

import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import type { Plugin } from 'vite'

import {
  type BoundaryRules,
  type BuildGraph,
  boundaryProblems,
  type ChunkFacts,
  type ModuleEdges,
  matches,
  type PreloadFacts,
  workerProblems,
} from './boundary-graph'

export const CONSOLE_RULES: BoundaryRules = {
  loaderHost: /[\\/]src[\\/]composition[\\/]console-pages\.ts$/,
  loaders: [/[\\/]composition[\\/]console-(users|account)\.ts$/],
  protected: [
    /[\\/]src[\\/]features[\\/]console[\\/]/,
    /[\\/]src[\\/]composition[\\/](accounts-api|console-users|console-account)\.ts$/,
    /[\\/]@orpc[\\/](client|contract)[\\/]/,
    /[\\/]packages[\\/]rpc[\\/]src[\\/](?!codes\.ts$)/,
  ],
  allowed: [
    /[\\/]features[\\/]console[\\/]console\.module\.ts$/,
    /[\\/]features[\\/]console[\\/]application[\\/]accounts\.service\.ts$/,
    /[\\/]features[\\/]console[\\/]domain[\\/]account-(search|card)\.entity\.ts$/,
  ],
}

/** The graph's view a plugin is given at the end of the build. */
interface Graph {
  getModuleIds(): IterableIterator<string>
  getModuleInfo(id: string): {
    readonly isEntry: boolean
    readonly importedIds: readonly string[]
    readonly dynamicallyImportedIds: readonly string[]
    readonly importers: readonly string[]
    readonly dynamicImporters: readonly string[]
  } | null
}

/** The modules `roots` reach in `graph`, a module `stop` names neither kept nor walked through. */
function reachedFrom(graph: Graph, roots: readonly string[], stop: (id: string) => boolean) {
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

/** The console's modules in `graph`: those the loaders' targets alone reach. */
export function consoleModulesOf(graph: Graph, rules: BoundaryRules): ReadonlySet<string> {
  const ids = [...graph.getModuleIds()]
  const isTarget = (id: string) => matches(rules.loaders, id)
  const entries = ids.filter((id) => graph.getModuleInfo(id)?.isEntry === true)
  const ordinary = reachedFrom(graph, entries, isTarget)

  return new Set(
    [...reachedFrom(graph, ids.filter(isTarget), () => false)].filter((id) => !ordinary.has(id)),
  )
}

/** A group of Rolldown's code splitting, as the build's output takes it. */
export interface CodeSplittingGroup {
  readonly name: string
  readonly includeDependenciesRecursively: boolean
  readonly test: (id: string) => boolean
}

/** Where the page is served, against which its addresses resolve. */
const PAGE = new URL('https://page.invalid/')

/**
 * The file of the build `address` names from the page, as the bundle names it (its query and hash
 * left out); none for another origin.
 */
function inBuild(address: string | undefined): string | undefined {
  if (address === undefined) {
    return undefined
  }

  const url = new URL(address, PAGE)

  return url.origin === PAGE.origin
    ? decodeURIComponent(url.pathname).replace(/^\//, '')
    : undefined
}

/** The files a page loads as module scripts, and those its `modulepreload` and `preload` links name. */
export function pageOf(html: string): BuildGraph['page'] {
  const scripts: string[] = []
  const preloads: string[] = []
  const attribute = (attributes: string, name: string) =>
    new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i')
      .exec(attributes)
      ?.slice(1)
      .find((value) => value !== undefined)

  for (const [, tag = '', attributes = ''] of html.matchAll(/<(script|link)\b([^>]*)>/gi)) {
    if (tag.toLowerCase() === 'script') {
      const file = inBuild(attribute(attributes, 'src'))

      if (file !== undefined) {
        scripts.push(file)
      }

      continue
    }

    const rels = (attribute(attributes, 'rel') ?? '').toLowerCase().split(/\s+/)
    const file = inBuild(attribute(attributes, 'href'))

    if (file !== undefined && rels.some((rel) => rel === 'modulepreload' || rel === 'preload')) {
      preloads.push(file)
    }
  }

  return { scripts, preloads }
}

/** The files the service worker's precache manifest names. */
export const precachedOf = (worker: string): string[] =>
  [...worker.matchAll(/url:"([^"]+)"/g)].flatMap(([, url]) => {
    const file = url === undefined ? undefined : inBuild(url)

    return file === undefined ? [] : [file]
  })

/**
 * The plugin that fills the console's chunk group from the graph, and, in a production build,
 * checks the boundary once the service worker is written: a build that breaks it fails with every
 * problem named.
 */
export function consoleBoundary(rules: BoundaryRules = CONSOLE_RULES): {
  readonly plugin: Plugin
  readonly group: CodeSplittingGroup
} {
  const consoleOnly = new Set<string>()
  const modules = new Map<string, ModuleEdges>()
  const chunks: ChunkFacts[] = []
  const preloads: PreloadFacts[] = []
  let dist = ''
  let production = false

  return {
    plugin: {
      name: 'perch:console-boundary',
      apply: 'build',
      config(_, env) {
        if (env.mode !== 'production') {
          return undefined
        }

        return {
          build: {
            modulePreload: {
              resolveDependencies: (file, deps, { hostId }) => {
                preloads.push({ host: hostId, file, deps: [...deps] })

                return deps
              },
            },
          },
        }
      },
      configResolved(config) {
        dist = resolve(config.root, config.build.outDir)
        production = config.mode === 'production'
      },
      buildEnd() {
        consoleOnly.clear()
        modules.clear()

        for (const id of consoleModulesOf(this, rules)) {
          consoleOnly.add(id)
        }

        for (const id of this.getModuleIds()) {
          const info = this.getModuleInfo(id)

          if (info !== null) {
            modules.set(id, {
              imports: [...info.importedIds],
              dynamicImports: [...info.dynamicallyImportedIds],
              importers: [...info.importers],
              dynamicImporters: [...info.dynamicImporters],
            })
          }
        }
      },
      writeBundle(_, bundle) {
        chunks.splice(0)

        for (const output of Object.values(bundle)) {
          if (output.type === 'chunk') {
            chunks.push({
              file: output.fileName,
              facade: output.facadeModuleId,
              modules: [...output.moduleIds],
              imports: [...output.imports],
              dynamicImports: [...output.dynamicImports],
            })
          }
        }
      },
      closeBundle: {
        order: 'post',
        sequential: true,
        handler() {
          if (!production) {
            return
          }

          const problems = boundaryProblems(
            {
              modules,
              chunks,
              preloads,
              page: pageOf(readFileSync(join(dist, 'index.html'), 'utf8')),
              precached: precachedOf(readFileSync(join(dist, 'sw.js'), 'utf8')),
            },
            rules,
          )

          if (problems.length > 0) {
            this.error(
              `the operator console's code reaches ordinary devices (apps/web/build/console-boundary.ts):\n${problems
                .map((problem) => `  ${problem}`)
                .join('\n')}`,
            )
          }
        },
      },
    },
    group: {
      name: 'console',
      includeDependenciesRecursively: false,
      test: (id) => consoleOnly.has(id),
    },
  }
}

/**
 * The guard of a worker's own build (Vite bundles each worker apart, and emits it as an asset the
 * page's check does not see): a worker that holds a module of the console fails the build.
 */
export function consoleWorkerGuard(rules: BoundaryRules = CONSOLE_RULES): Plugin {
  return {
    name: 'perch:console-worker-guard',
    buildEnd() {
      const problems = workerProblems(this.getModuleIds(), rules)

      if (problems.length > 0) {
        this.error(
          `the operator console's code reaches ordinary devices (apps/web/build/console-boundary.ts):\n${problems
            .map((problem) => `  ${problem}`)
            .join('\n')}`,
        )
      }
    },
  }
}
