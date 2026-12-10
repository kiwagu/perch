/**
 * The check of the operator console's boundary in a build, apart from the bundler: which modules
 * are the console's own (`protectedModules`), and what of a build breaks the boundary
 * (`boundaryProblems`), from the facts the plugin of `console-boundary.ts` records while bundling
 * and reads from the written page and service worker.
 */

/** What the boundary keeps the console's code by. */
export interface BoundaryRules {
  /** The module that holds the console's two page loaders. */
  readonly loaderHost: RegExp
  /** The loaders' targets, where the console's code starts. */
  readonly loaders: readonly RegExp[]
  /** The console's own modules, which no ordinary load path may reach. */
  readonly protected: readonly RegExp[]
  /** What an ordinary page may hold of the console: what registers its routes. */
  readonly allowed: readonly RegExp[]
}

/** A module's edges in the graph. */
export interface ModuleEdges {
  readonly imports: readonly string[]
  readonly dynamicImports: readonly string[]
  readonly importers: readonly string[]
  readonly dynamicImporters: readonly string[]
}

/** A written chunk: its file, the module it is the facade of, the modules it holds, its imports. */
export interface ChunkFacts {
  readonly file: string
  readonly facade: string | null
  readonly modules: readonly string[]
  readonly imports: readonly string[]
  readonly dynamicImports: readonly string[]
}

/** The files Vite preloads with a dynamic import of `file` from the chunk `host`. */
export interface PreloadFacts {
  readonly host: string
  readonly file: string
  readonly deps: readonly string[]
}

/** What a build is, as the check reads it. */
export interface BuildGraph {
  readonly modules: ReadonlyMap<string, ModuleEdges>
  readonly chunks: readonly ChunkFacts[]
  readonly preloads: readonly PreloadFacts[]
  /** What the page loads: what it runs as code, the other files it fetches, its inline scripts. */
  readonly page: {
    /** The files of its scripts, and those its links preload as scripts. */
    readonly scripts: readonly string[]
    /** The other files its links preload or prefetch. */
    readonly preloads: readonly string[]
    /** How many scripts it holds inline. */
    readonly inline: number
  }
  /** The files the service worker precaches. */
  readonly precached: readonly string[]
}

/** Whether any of `patterns` matches the module `id`. */
export const matches = (patterns: readonly RegExp[], id: string) =>
  patterns.some((pattern) => pattern.test(id))

/**
 * The protected modules of `modules`: those `rules.protected` names but `rules.allowed` does not,
 * and every module whose importers are all protected (the dependencies only they use).
 */
export function protectedModules(
  modules: ReadonlyMap<string, ModuleEdges>,
  rules: BoundaryRules,
): ReadonlySet<string> {
  const found = new Set(
    [...modules.keys()].filter((id) => matches(rules.protected, id) && !matches(rules.allowed, id)),
  )

  for (let grew = true; grew; ) {
    grew = false

    for (const [id, edges] of modules) {
      const importers = [...edges.importers, ...edges.dynamicImporters]

      if (
        !found.has(id) &&
        importers.length > 0 &&
        importers.every((importer) => found.has(importer))
      ) {
        found.add(id)
        grew = true
      }
    }
  }

  return found
}

/** How an ordinary load path reached a chunk. */
type Reach = 'page' | 'static' | 'dynamic' | 'preload'

/** The problems of `graph`'s boundary under `rules`; none for a build that keeps it. */
export function boundaryProblems(graph: BuildGraph, rules: BoundaryRules): string[] {
  const problems: string[] = []
  const isProtected = protectedModules(graph.modules, rules)

  // The loaders' targets: each imported by the loader host alone, dynamically.
  for (const [id, edges] of graph.modules) {
    if (!matches(rules.loaders, id)) {
      continue
    }

    for (const importer of edges.importers) {
      problems.push(`(a) ${importer} imports the console's loader ${id} (static)`)
    }

    for (const importer of edges.dynamicImporters.filter((each) => !rules.loaderHost.test(each))) {
      problems.push(`(a) ${importer} imports the console's loader ${id} (dynamic)`)
    }
  }

  const holds = (chunk: ChunkFacts, test: (id: string) => boolean) =>
    chunk.modules.some(test) || (chunk.facade !== null && test(chunk.facade))
  const hosts = new Set(
    graph.chunks
      .filter((chunk) => holds(chunk, (id) => rules.loaderHost.test(id)))
      .map(({ file }) => file),
  )
  const targets = new Set(
    graph.chunks
      .filter((chunk) => holds(chunk, (id) => matches(rules.loaders, id)))
      .map(({ file }) => file),
  )
  const exempt = (host: string, file: string) => hosts.has(host) && targets.has(file)
  const chunks = new Map(graph.chunks.map((chunk) => [chunk.file, chunk]))

  // Code the page runs that the bundle did not emit, whatever its name: what it imports is out of
  // the check's sight.
  for (const file of graph.page.scripts.filter((each) => !chunks.has(each))) {
    problems.push(
      `(a) the page loads ${file}, which is no chunk of the build: the check cannot see what it imports`,
    )
  }

  if (graph.page.inline > 0) {
    problems.push(
      `(a) the page holds ${graph.page.inline} inline script(s): the check cannot see what they import`,
    )
  }
  const reached = new Map<string, Reach>()
  const waiting: Array<readonly [string, Reach]> = [
    ...graph.page.scripts.map((file) => [file, 'page'] as const),
    ...graph.page.preloads.map((file) => [file, 'page'] as const),
  ]

  for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
    const [file, how] = next
    const chunk = chunks.get(file)

    if (reached.has(file) || chunk === undefined) {
      continue
    }

    reached.set(file, how)
    waiting.push(...chunk.imports.map((each) => [each, 'static'] as const))

    for (const target of chunk.dynamicImports.filter((each) => !exempt(file, each))) {
      waiting.push([target, 'dynamic'])

      for (const preload of graph.preloads.filter(
        (each) => each.host === file && each.file === target,
      )) {
        waiting.push(...preload.deps.map((dep) => [dep, 'preload'] as const))
      }
    }
  }

  const precached = new Set(graph.precached)

  for (const [file, how] of reached) {
    const chunk = chunks.get(file)

    for (const id of chunk === undefined
      ? []
      : [...chunk.modules, ...(chunk.facade === null ? [] : [chunk.facade])]) {
      if (isProtected.has(id)) {
        problems.push(`(a) ${file} holds the console's ${id}, reached by ${how}`)
      }
    }

    if (!precached.has(file)) {
      problems.push(`(c) ${file} is reached by ${how} but not precached`)
    }
  }

  for (const chunk of graph.chunks.filter(({ file }) => precached.has(file))) {
    for (const id of [...chunk.modules, ...(chunk.facade === null ? [] : [chunk.facade])]) {
      if (isProtected.has(id)) {
        problems.push(`(b) the precached ${chunk.file} holds the console's ${id}`)
      }
    }
  }

  return [...new Set(problems)]
}

/**
 * The problems of a worker bundle that holds `moduleIds`: every worker is loaded by the ordinary
 * app (the console has none), so a module the console's rules name, and do not allow, in a worker
 * reaches every device.
 */
export function workerProblems(moduleIds: Iterable<string>, rules: BoundaryRules): string[] {
  return [...moduleIds]
    .filter((id) => matches(rules.protected, id) && !matches(rules.allowed, id))
    .map((id) => `(a) a worker bundle holds the console's ${id}`)
}
