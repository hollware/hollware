import { minifySync, parseSync, Visitor } from 'vite-plus'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { newId } from '../packages/core/src/ids.ts'
import { lazily } from '../packages/server/src/lazily.ts'
import { generatePersonalToken, hashPersonalToken } from '../packages/core/src/tokens.ts'

const KIB = 1024

export interface Ceiling {
  readonly gzipKiB: number
  readonly reason: string
}

export interface StartupCeiling {
  readonly ms: number
  readonly reason: string
}

export interface Budgets {
  readonly main: Ceiling
  readonly total: Ceiling
  readonly adminEntry: Ceiling
  readonly admin: Ceiling
  readonly startup: StartupCeiling
  readonly lazyPackages: { readonly packages: readonly string[]; readonly reason: string }
  readonly lazySources: { readonly files: readonly string[]; readonly reason: string }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readCeiling(value: unknown, name: string): Ceiling {
  if (
    !isRecord(value) ||
    typeof value.gzipKiB !== 'number' ||
    !Number.isFinite(value.gzipKiB) ||
    value.gzipKiB <= 0 ||
    typeof value.reason !== 'string' ||
    value.reason.trim() === ''
  ) {
    throw new Error(
      `budgets.json: "${name}" must be { "gzipKiB": <a positive number>, "reason": "<why>" }`,
    )
  }
  return { gzipKiB: value.gzipKiB, reason: value.reason }
}

export function parseBudgets(text: string): Budgets {
  const json: unknown = JSON.parse(text)
  if (!isRecord(json)) throw new Error('budgets.json must hold an object')
  const lazy = json.lazyPackages
  if (
    !isRecord(lazy) ||
    !Array.isArray(lazy.packages) ||
    lazy.packages.length === 0 ||
    !lazy.packages.every((name): name is string => typeof name === 'string' && name !== '') ||
    typeof lazy.reason !== 'string' ||
    lazy.reason.trim() === ''
  ) {
    throw new Error(
      'budgets.json: "lazyPackages" must be { "packages": [<names>], "reason": "<why>" } with at least one name',
    )
  }
  const sources = json.lazySources
  if (
    !isRecord(sources) ||
    !Array.isArray(sources.files) ||
    sources.files.length === 0 ||
    !sources.files.every((file): file is string => typeof file === 'string' && file !== '') ||
    typeof sources.reason !== 'string' ||
    sources.reason.trim() === ''
  ) {
    throw new Error(
      'budgets.json: "lazySources" must be { "files": [<paths from the root>], "reason": "<why>" } with at least one path',
    )
  }
  const startup = json.startup
  if (
    !isRecord(startup) ||
    typeof startup.ms !== 'number' ||
    !Number.isFinite(startup.ms) ||
    startup.ms <= 0 ||
    typeof startup.reason !== 'string' ||
    startup.reason.trim() === ''
  ) {
    throw new Error(
      'budgets.json: "startup" must be { "ms": <a positive number>, "reason": "<why>" }',
    )
  }
  const main = readCeiling(json.main, 'main')
  const total = readCeiling(json.total, 'total')
  return {
    main,
    total,
    adminEntry: readCeiling(json.adminEntry, 'adminEntry'),
    admin: readCeiling(json.admin, 'admin'),
    startup: { ms: startup.ms, reason: startup.reason },
    lazyPackages: { packages: lazy.packages, reason: lazy.reason },
    lazySources: { files: sources.files, reason: sources.reason },
  }
}

export interface ModuleSize {
  readonly file: string
  readonly bytes: number
  readonly gzipBytes: number
  readonly read?: 'published' | 'preview' | undefined
  readonly startup: boolean
  readonly packages: readonly string[]
  readonly sources: readonly string[]
  readonly imports: readonly string[]
}

export interface EarlyRead {
  readonly file: string
  readonly cycle: readonly string[]
  readonly names: readonly string[]
  readonly statement: string
}

export interface Measurement {
  readonly main: string
  readonly modules: readonly ModuleSize[]
  readonly earlyReads: readonly EarlyRead[]
  readonly startupGzipBytes: number
  readonly totalGzipBytes: number
}

export function gzipBytes(content: Uint8Array): number {
  return gzipSync(content).length
}

export function packageOfSource(source: string): string | null {
  const marker = 'node_modules/'
  const at = source.lastIndexOf(marker)
  if (at === -1) return null
  const [first, second] = source.slice(at + marker.length).split('/')
  if (first === undefined || first === '') return null
  return first.startsWith('@') && second !== undefined ? `${first}/${second}` : first
}

function moduleFiles(directory: string, base = directory): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : moduleFiles(path, base)
    return /\.m?js$/.test(entry.name) ? [relative(base, path).split('\\').join('/')] : []
  })
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'))
}

const READERS = [
  'rpc/methods',
  'db/reads',
  'db/indexed',
  'ops/read-handlers',
  'ops/get-entry',
  'ops/resolve',
  'ops/describe-site',
  'ops/list-entries',
  'ops/search',
].map((name) => '/server/src/' + name + '.ts')
const PREVIEW = '/server/src/ops/candidate.ts'

function sourcesOf(path: string, reads: Set<string>): string[] {
  if (!existsSync(`${path}.map`)) return []
  const map = readJson(`${path}.map`)
  const sources = isRecord(map) && Array.isArray(map.sources) ? map.sources : []
  const contents = isRecord(map) && Array.isArray(map.sourcesContent) ? map.sourcesContent : []
  for (const [i, source] of sources.entries()) {
    if (typeof source !== 'string' || !READERS.some((file) => source.endsWith(file))) continue
    const text: unknown = contents[i]
    if (typeof text !== 'string')
      throw new Error(`Missing source text for ${source} in ${path}.map`)
    new Visitor({
      ImportExpression({ source: node }) {
        const name =
          node.type === 'Literal'
            ? node.value
            : node.type === 'TemplateLiteral' && node.expressions.length === 0
              ? node.quasis[0]?.value.cooked
              : null
        if (typeof name === 'string' && name.startsWith('.') && name.endsWith('.ts'))
          reads.add(resolve(dirname(path), dirname(source), name).split('\\').join('/'))
      },
    }).visit(parseSync(source, text).program)
  }
  return sources.filter((source): source is string => typeof source === 'string')
}

function packagesIn(sources: readonly string[]): string[] {
  const names = new Set<string>()
  for (const source of sources) {
    const name = packageOfSource(source)
    if (name !== null) names.add(name)
  }
  return [...names].sort()
}

function ownSourcesIn(path: string, sources: readonly string[]): string[] {
  return sources
    .filter((source) => packageOfSource(source) === null)
    .map((source) => resolve(dirname(path), source).split('\\').join('/'))
    .sort()
}

function graphOf(directory: string) {
  const manifestPath = join(directory, '.vite', 'manifest.json')
  if (!existsSync(manifestPath)) {
    throw new Error(`${manifestPath} does not exist: the build must write its Vite manifest`)
  }
  const manifest = readJson(manifestPath)
  const chunks = isRecord(manifest) ? Object.values(manifest).filter(isRecord) : []
  const byKey = new Map(Object.entries(isRecord(manifest) ? manifest : {}))
  const importsOf = (file: string): string[] => {
    const chunk = chunks.find((entry) => entry.file === file)
    const keys = chunk !== undefined && Array.isArray(chunk.imports) ? chunk.imports : []
    return keys
      .map((key) => byKey.get(String(key)))
      .flatMap((entry) => (isRecord(entry) && typeof entry.file === 'string' ? [entry.file] : []))
      .sort()
  }
  const closure = (roots: string[]) => {
    const files = new Set<string>()
    const pending: unknown[] = roots.map((root) => {
      const entry = chunks.find((chunk) => chunk.file === root)
      if (entry === undefined) throw new Error(`the Vite manifest has no chunk for ${root}`)
      return entry
    })
    for (let chunk = pending.pop(); chunk !== undefined; chunk = pending.pop()) {
      if (!isRecord(chunk) || typeof chunk.file !== 'string' || files.has(chunk.file)) continue
      files.add(chunk.file)
      if (Array.isArray(chunk.imports)) {
        for (const key of chunk.imports) pending.push(byKey.get(String(key)))
      }
    }
    return files
  }
  return { closure, importsOf }
}

export function measureBuild(directory: string, requireReaders = false): Measurement {
  const config = readJson(join(directory, 'wrangler.json'))
  const main = isRecord(config) && typeof config.main === 'string' ? config.main : undefined
  if (main === undefined) throw new Error(`${directory}/wrangler.json has no "main"`)
  const { closure, importsOf } = graphOf(directory)
  const startup = closure([main])
  const roots = new Set<string>()
  const modules = moduleFiles(directory)
    .sort()
    .map((file): ModuleSize => {
      const path = join(directory, file)
      const content = readFileSync(path)
      const sources = sourcesOf(path, roots)
      return {
        file,
        bytes: content.length,
        gzipBytes: gzipBytes(content),
        startup: startup.has(file),
        packages: packagesIn(sources),
        sources: ownSourcesIn(path, sources),
        imports: importsOf(file),
      }
    })
  if (!modules.some((module) => module.file === main)) {
    throw new Error(`the main module ${main} is not among the files of ${directory}`)
  }
  if (requireReaders) {
    for (const file of READERS) {
      if (!modules.some((m) => m.sources.some((source) => source.endsWith(file))))
        throw new Error(`Missing RPC reader ${file} in the source maps`)
    }
  }
  const reachable = (preview: boolean) =>
    closure(
      modules
        .filter(
          (m) =>
            !m.startup &&
            m.sources.some((source) => roots.has(source) && source.endsWith(PREVIEW) === preview),
        )
        .map((m) => m.file),
    )
  const published = reachable(false)
  const previews = reachable(true)
  const sum = (selected: readonly ModuleSize[]) =>
    selected.reduce((total, module) => total + module.gzipBytes, 0)
  const codeOf = (file: string) => readFileSync(join(directory, file), 'utf8')
  return {
    main,
    earlyReads: chunkCycles(modules).flatMap((cycle) => earlyReads(cycle, codeOf)),
    modules: modules.map((m) => ({
      ...m,
      read: published.has(m.file) ? 'published' : previews.has(m.file) ? 'preview' : undefined,
    })),
    startupGzipBytes: sum(modules.filter((module) => module.startup)),
    totalGzipBytes: sum(modules),
  }
}

export interface AdminMeasurement {
  readonly entryGzipBytes: number
  readonly totalGzipBytes: number
}

export function measureAdmin(directory: string): AdminMeasurement {
  const html = readFileSync(join(directory, 'index.html'), 'utf8')
  const files = readdirSync(join(directory, 'assets'), {
    encoding: 'utf8',
    recursive: true,
  }).filter((name) => /\.(?:js|css)$/.test(name))
  const sum = (names: readonly string[]) =>
    names.reduce(
      (total, name) => total + gzipBytes(readFileSync(join(directory, 'assets', name))),
      0,
    )
  const entry = files.filter((name) => html.includes(`/assets/${name}"`))
  if (entry.length === 0) throw new Error(`${directory}/index.html loads none of its assets`)
  return { entryGzipBytes: sum(entry), totalGzipBytes: sum(files) }
}

export interface Violation {
  readonly rule:
    | 'main-ceiling'
    | 'total-ceiling'
    | 'admin-entry-ceiling'
    | 'admin-ceiling'
    | 'read-imports-write'
    | 'not-lazy'
    | 'no-lazy-chunk'
    | 'warm-write-ceiling'
    | 'startup-ceiling'
    | 'chunk-cycle'
  readonly message: string
}

function kib(bytes: number): string {
  return `${(bytes / KIB).toFixed(2)} KiB`
}

function overCeiling(
  rule: Violation['rule'],
  what: string,
  bytes: number,
  ceiling: Ceiling,
): Violation[] {
  if (bytes <= ceiling.gzipKiB * KIB) return []
  return [
    {
      rule,
      message: `${what} is ${kib(bytes)} gzipped, over the ceiling of ${ceiling.gzipKiB} KiB in budgets.json. ${ceiling.reason} Make the build smaller; raising a ceiling says why in its reason.`,
    },
  ]
}

export function checkAdmin(measurement: AdminMeasurement, budgets: Budgets): Violation[] {
  return [
    ...overCeiling(
      'admin-entry-ceiling',
      'what the admin loads before its first screen',
      measurement.entryGzipBytes,
      budgets.adminEntry,
    ),
    ...overCeiling('admin-ceiling', 'the whole admin', measurement.totalGzipBytes, budgets.admin),
  ]
}

export function chunkCycles(modules: readonly ModuleSize[]): string[][] {
  const importsOf = new Map(modules.map((module) => [module.file, module.imports]))
  const order = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const cycles: string[][] = []
  const visit = (file: string): void => {
    order.set(file, order.size)
    low.set(file, order.get(file) ?? 0)
    stack.push(file)
    for (const next of importsOf.get(file) ?? []) {
      if (!importsOf.has(next)) continue
      if (!order.has(next)) {
        visit(next)
        low.set(file, Math.min(low.get(file) ?? 0, low.get(next) ?? 0))
      } else if (stack.includes(next)) {
        low.set(file, Math.min(low.get(file) ?? 0, order.get(next) ?? 0))
      }
    }
    if (low.get(file) !== order.get(file)) return
    const component: string[] = []
    for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
      component.push(top)
      if (top === file) break
    }
    if (component.length > 1 || (importsOf.get(file) ?? []).includes(file)) {
      cycles.push(component.sort())
    }
  }
  for (const module of [...modules].sort((a, b) => a.file.localeCompare(b.file))) {
    if (!order.has(module.file)) visit(module.file)
  }
  return cycles.sort((a, b) => (a[0] ?? '').localeCompare(b[0] ?? ''))
}

type Node = Record<string, unknown> & { readonly type: string }

const isNode = (value: unknown): value is Node => isRecord(value) && typeof value.type === 'string'

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])

function nameOf(value: unknown): string | undefined {
  if (!isNode(value)) return undefined
  if (typeof value.name === 'string') return value.name
  return typeof value.value === 'string' ? value.value : undefined
}

function topLevel(code: string, file: string): Node[] {
  const body: unknown = parseSync(file, code).program.body
  return Array.isArray(body) ? body.filter(isNode) : []
}

function hoistedExports(body: readonly Node[]): Set<string> {
  const functions = new Set(
    body.flatMap((node) =>
      node.type === 'FunctionDeclaration' && nameOf(node.id) !== undefined ? [nameOf(node.id)] : [],
    ),
  )
  const hoisted = new Set<string>()
  for (const node of body) {
    if (node.type !== 'ExportNamedDeclaration' || node.source !== null) continue
    const declared = isNode(node.declaration) ? node.declaration : undefined
    const name = nameOf(declared?.id)
    if (declared?.type === 'FunctionDeclaration' && name !== undefined) hoisted.add(name)
    const specifiers = Array.isArray(node.specifiers) ? node.specifiers.filter(isNode) : []
    for (const specifier of specifiers) {
      const local = nameOf(specifier.local)
      const exported = nameOf(specifier.exported)
      if (local !== undefined && exported !== undefined && functions.has(local))
        hoisted.add(exported)
    }
  }
  return hoisted
}

const unwrapped = (value: unknown): unknown =>
  isNode(value) && value.type === 'ParenthesizedExpression' ? unwrapped(value.expression) : value

const DEFERRING = new Set(['setTimeout', 'setInterval', 'queueMicrotask', 'Proxy'])

const DEFERRING_METHODS = new Set(['then', 'catch', 'finally'])

const bodyOf = (fn: unknown): unknown => {
  const one = isNode(fn) && fn.type === 'MethodDefinition' ? fn.value : fn
  return isNode(one) && FUNCTIONS.has(one.type) ? [one.params, one.body] : one
}

const calleeOf = (value: unknown): unknown => {
  const one = unwrapped(value)
  if (!isNode(one) || one.type !== 'SequenceExpression' || !Array.isArray(one.expressions))
    return one
  return calleeOf(one.expressions.at(-1))
}

function patternNames(pattern: unknown): string[] {
  if (!isNode(pattern)) return []
  if (pattern.type === 'Identifier') return typeof pattern.name === 'string' ? [pattern.name] : []
  if (pattern.type === 'AssignmentPattern') return patternNames(pattern.left)
  if (pattern.type === 'RestElement') return patternNames(pattern.argument)
  const parts = pattern.type === 'ArrayPattern' ? pattern.elements : pattern.properties
  if (!['ArrayPattern', 'ObjectPattern'].includes(pattern.type) || !Array.isArray(parts)) return []
  return parts.flatMap((part: unknown) =>
    patternNames(isNode(part) && part.type === 'Property' ? part.value : part),
  )
}

function within(value: unknown, visit: (node: Node) => void): void {
  if (Array.isArray(value)) {
    for (const one of value) within(one, visit)
    return
  }
  if (!isNode(value)) return
  visit(value)
  if (FUNCTIONS.has(value.type) || value.type === 'MethodDefinition') return
  for (const [key, child] of Object.entries(value)) if (key !== 'type') within(child, visit)
}

interface Frame {
  readonly parent?: Frame
  readonly declared: ReadonlySet<string>
  readonly bindings: ReadonlyMap<string, readonly unknown[]>
  readonly keyed: ReadonlySet<string>
}

function bindingsIn(root: unknown): Omit<Frame, 'parent' | 'declared'> {
  const bindings = new Map<string, unknown[]>()
  const keyed = new Set<string>()
  const add = (key: string, value: unknown) =>
    bindings.set(key, [...(bindings.get(key) ?? []), value])
  const bind = (name: string | undefined, value: unknown) => {
    const one = unwrapped(value)
    if (name === undefined || !isNode(one)) return
    if (RUNNABLE.has(one.type)) {
      if (!FUNCTIONS.has(one.type)) keyed.add(name)
      for (const [key, fn] of runnables(name, one)) add(key, fn)
    } else if (BOUND.has(one.type)) add(name, one)
  }
  within(root, (node) => {
    if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration')
      bind(nameOf(node.id), node)
    if (node.type === 'VariableDeclarator' && isNode(node.id) && node.id.type === 'Identifier')
      bind(nameOf(node.id), node.init)
    if (node.type !== 'AssignmentExpression' || node.operator !== '=' || !isNode(node.left)) return
    if (node.left.type === 'Identifier') bind(nameOf(node.left), node.right)
    const { object, property, computed } = node.left
    const owner = unwrapped(object)
    const right = unwrapped(node.right)
    if (node.left.type !== 'MemberExpression' || computed === true || !isNode(owner)) return
    if (owner.type !== 'Identifier' || !isNode(right) || !CALLABLE.has(right.type)) return
    add(`${nameOf(owner)}.${nameOf(property)}`, right)
  })
  return { bindings, keyed }
}

function declaredIn(fn: Node): Set<string> {
  const names = Array.isArray(fn.params) ? fn.params.flatMap(patternNames) : []
  if (fn.type === 'FunctionExpression') names.push(...patternNames(fn.id))
  const body = isNode(fn.body) && Array.isArray(fn.body.body) ? fn.body.body.filter(isNode) : []
  for (const statement of body) {
    if (statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration')
      names.push(...patternNames(statement.id))
    if (statement.type === 'VariableDeclaration' && Array.isArray(statement.declarations))
      for (const one of statement.declarations.filter(isNode)) names.push(...patternNames(one.id))
  }
  within(fn.body, (node) => {
    if (node.type !== 'VariableDeclaration' || node.kind !== 'var') return
    if (Array.isArray(node.declarations))
      for (const one of node.declarations.filter(isNode)) names.push(...patternNames(one.id))
  })
  return new Set(names)
}

const frames = new WeakMap<Node, Omit<Frame, 'parent'>>()

function frameOf(fn: Node, parent: Frame): Frame {
  const known = frames.get(fn) ?? { declared: declaredIn(fn), ...bindingsIn(fn.body) }
  frames.set(fn, known)
  return { ...known, parent }
}

interface Scope {
  readonly values: ReadonlySet<string>
  readonly calls: ReadonlySet<string>
  readonly lazy: ReadonlySet<string>
  readonly module: Frame
}

function uses(root: unknown, scope: Scope, running = false): string[] {
  const { values, calls, lazy, module } = scope
  const found = new Set<string>()
  const ran = new Set<unknown>()
  const entered = new Set<unknown>()
  const shadowed = (name: string, frame: Frame): boolean => {
    for (let at = frame; at.parent !== undefined; at = at.parent)
      if (at.declared.has(name)) return true
    return false
  }
  const loader = (value: unknown, frame: Frame): boolean => {
    if (!isNode(value) || value.type !== 'CallExpression') return false
    const callee = calleeOf(value.callee)
    const name = isNode(callee) && callee.type === 'Identifier' ? nameOf(callee) : undefined
    return name !== undefined && lazy.has(name) && !shadowed(name, frame)
  }
  const enter = (fn: Node, frame: Frame): void => {
    if (entered.has(fn)) return
    entered.add(fn)
    walk([fn.params, fn.body], frameOf(fn, frame))
  }
  const run = (one: unknown, frame: Frame): void => {
    if (ran.has(one)) return
    ran.add(one)
    if (Array.isArray(one)) walk(one, frame)
    else call(one, frame)
  }
  const resolve = (name: string, frame: Frame, method?: string): boolean => {
    for (let at = frame; at.parent !== undefined; at = at.parent) {
      const own = method === undefined || !at.keyed.has(name) ? at.bindings.get(name) : undefined
      const member = method === undefined ? undefined : at.bindings.get(`${name}.${method}`)
      for (const one of [...(own ?? []), ...(member ?? [])]) run(one, at)
      if (at.declared.has(name)) return true
    }
    return false
  }
  const call = (callee: unknown, frame: Frame): void => {
    const one = calleeOf(callee)
    if (!isNode(one)) return
    if (FUNCTIONS.has(one.type)) return enter(one, frame)
    if (loader(one, frame)) return call(Array.isArray(one.arguments) ? one.arguments[0] : [], frame)
    const member = one.type === 'MemberExpression' && one.computed !== true
    const owner = member ? unwrapped(one.object) : one
    const named = isNode(owner) && owner.type === 'Identifier' ? nameOf(owner) : undefined
    const method = member ? nameOf(one.property) : undefined
    if (named === undefined || (member && method === undefined)) return
    if (resolve(named, frame, method)) return
    const key = method === undefined ? named : `${named}.${method}`
    if (calls.has(key) || (member && calls.has(named) && !module.keyed.has(named)))
      found.add(`${key}()`)
  }
  const release = (arg: unknown, frame: Frame): void => {
    const one = unwrapped(arg)
    if (!isNode(one)) return
    if (one.type === 'SpreadElement') return release(one.argument, frame)
    const parts =
      one.type === 'ObjectExpression'
        ? one.properties
        : one.type === 'ArrayExpression'
          ? one.elements
          : undefined
    if (parts === undefined) return call(one, frame)
    for (const part of Array.isArray(parts) ? parts : [])
      release(isNode(part) && part.type === 'Property' ? part.value : part, frame)
  }
  const walk = (value: unknown, frame: Frame): void => {
    if (Array.isArray(value)) {
      for (const one of value) walk(one, frame)
      return
    }
    if (!isNode(value)) return
    if (FUNCTIONS.has(value.type) || value.type === 'MethodDefinition') return
    if (value.type === 'PropertyDefinition' && value.static !== true) return
    if (value.type === 'Property' && value.computed !== true) return walk(value.value, frame)
    if (value.type === 'MemberExpression' && value.computed !== true)
      return walk(value.object, frame)
    const name = value.type === 'Identifier' ? nameOf(value) : undefined
    if (name !== undefined && values.has(name) && !shadowed(name, frame)) found.add(name)
    if (value.type === 'CallExpression' || value.type === 'NewExpression') {
      const args: unknown[] = Array.isArray(value.arguments) ? value.arguments : []
      walk(value.callee, frame)
      if (loader(value, frame)) return walk(args, frame)
      call(value.callee, frame)
      const callee = calleeOf(value.callee)
      const member = isNode(callee) && callee.type === 'MemberExpression'
      const named = nameOf(member ? unwrapped(callee.object) : callee)
      const method = member ? nameOf(callee.property) : undefined
      const deferred =
        (method !== undefined && DEFERRING_METHODS.has(method)) ||
        (!member && named !== undefined && DEFERRING.has(named) && !shadowed(named, frame))
      for (const arg of args) {
        walk(arg, frame)
        if (!deferred) release(arg, frame)
      }
      return
    }
    for (const [key, child] of Object.entries(value)) if (key !== 'type') walk(child, frame)
  }
  if (running && Array.isArray(root)) for (const one of root) run(one, module)
  else walk(root, module)
  return [...found].sort()
}

function runnables(name: string, node: Node): [string, unknown][] {
  if (FUNCTIONS.has(node.type)) return [[name, node]]
  const object = node.type === 'ObjectExpression'
  const members = object ? node.properties : Object(node.body).body
  const runs: [string, unknown][] = []
  const made: unknown[] = []
  for (const member of Array.isArray(members) ? members.filter(isNode) : []) {
    const key = nameOf(member.key)
    const value = unwrapped(member.value)
    const fn = isNode(value) && FUNCTIONS.has(value.type)
    const held = isNode(value) && object && BOUND.has(value.type)
    if (member.kind === 'constructor') made.push(bodyOf(value))
    else if (member.type === 'PropertyDefinition' && member.static !== true) made.push(value)
    else if (key !== undefined && (held || (fn && (object || member.static === true))))
      runs.push([`${name}.${key}`, value])
  }
  return object ? runs : [[name, made], ...runs]
}

const RUNNABLE = new Set([...FUNCTIONS, 'ClassDeclaration', 'ClassExpression', 'ObjectExpression'])

const BOUND = new Set(['Identifier', 'CallExpression'])

const CALLABLE = new Set([...FUNCTIONS, ...BOUND])

function functionsIn(statements: unknown): [string, unknown][] {
  if (!Array.isArray(statements)) return []
  return statements.filter(isNode).flatMap((node): [string, unknown][] => {
    const name = nameOf(node.id)
    if (node.type === 'FunctionDeclaration' && name !== undefined) return [[name, node]]
    if (node.type !== 'VariableDeclaration' || !Array.isArray(node.declarations)) return []
    return node.declarations.filter(isNode).flatMap((declarator): [string, unknown][] => {
      const local = nameOf(declarator.id)
      const init = unwrapped(declarator.init)
      return local !== undefined && isNode(init) && FUNCTIONS.has(init.type) ? [[local, init]] : []
    })
  })
}

const shape = (value: unknown): string =>
  JSON.stringify(value, (key, part: unknown) =>
    key === 'start' || key === 'end' || key === 'name'
      ? undefined
      : typeof part === 'bigint'
        ? `${part}n`
        : part,
  )

const LAZILY = shape(
  bodyOf(
    topLevel(minifySync('lazily.js', `export ${String(lazily)}`).code, 'lazily.js')[0]?.declaration,
  ),
)

const isLazily = (fn: unknown): boolean =>
  isNode(fn) && FUNCTIONS.has(fn.type) && shape(bodyOf(fn)) === LAZILY

function exportedFunctions(body: readonly Node[]): Map<string, unknown> {
  const locals = new Map(functionsIn(body))
  const exported = new Map<string, unknown>()
  for (const node of body) {
    if (node.type !== 'ExportNamedDeclaration' || node.source !== null) continue
    for (const [name, fn] of functionsIn([node.declaration])) exported.set(name, fn)
    const specifiers = Array.isArray(node.specifiers) ? node.specifiers.filter(isNode) : []
    for (const specifier of specifiers) {
      const local = nameOf(specifier.local)
      const name = nameOf(specifier.exported)
      if (local !== undefined && name !== undefined && locals.has(local))
        exported.set(name, locals.get(local))
    }
  }
  return exported
}

export function earlyReads(
  cycle: readonly string[],
  codeOf: (file: string) => string,
): EarlyRead[] {
  const bodies = new Map<string, Node[]>()
  const bodyIn = (file: string): Node[] => {
    const known = bodies.get(file) ?? topLevel(codeOf(file), file)
    bodies.set(file, known)
    return known
  }
  const hoisted = new Map(cycle.map((file) => [file, hoistedExports(bodyIn(file))]))
  const reads: EarlyRead[] = []
  for (const file of cycle) {
    const body = bodyIn(file)
    const values = new Set<string>()
    const calls = new Set<string>()
    const lazy = new Set<string>()
    for (const node of body) {
      if (node.type !== 'ImportDeclaration' || !isNode(node.source)) continue
      const source = String(node.source.value)
      if (!/^\..*\.m?js$/.test(source)) continue
      const from = posix.join(posix.dirname(file), source)
      const specifiers = Array.isArray(node.specifiers) ? node.specifiers.filter(isNode) : []
      const exported = exportedFunctions(bodyIn(from))
      for (const specifier of specifiers) {
        const local = nameOf(specifier.local)
        const imported = nameOf(specifier.imported)
        if (local === undefined) continue
        if (imported !== undefined && isLazily(exported.get(imported))) lazy.add(local)
        if (!cycle.includes(from)) continue
        const isFunction = imported !== undefined && (hoisted.get(from)?.has(imported) ?? false)
        ;(isFunction ? calls : values).add(local)
      }
    }
    if (values.size === 0 && calls.size === 0) continue
    const module = { declared: new Set<string>(), ...bindingsIn(body) }
    for (const [name, list] of module.bindings) if (list.some(isLazily)) lazy.add(name)
    const scope = { values, calls, lazy, module }
    for (let grew = true; grew;) {
      grew = false
      for (const [name, list] of module.bindings) {
        if (calls.has(name) || uses(list, scope, true).length === 0) continue
        calls.add(name)
        grew = true
      }
    }
    const code = codeOf(file)
    for (const node of body) {
      if (node.type === 'ImportDeclaration' || node.type === 'FunctionDeclaration') continue
      if (node.type === 'ExportNamedDeclaration' && !isNode(node.declaration)) continue
      const names = uses(node, scope)
      if (names.length === 0) continue
      const start = typeof node.start === 'number' ? node.start : 0
      const end = typeof node.end === 'number' ? node.end : start
      reads.push({ file, cycle, names, statement: code.slice(start, Math.min(end, start + 80)) })
    }
  }
  return reads
}

export function checkBudgets(measurement: Measurement, budgets: Budgets): Violation[] {
  const violations = [
    ...overCeiling(
      'main-ceiling',
      `the main module and what it imports at startup`,
      measurement.startupGzipBytes,
      budgets.main,
    ),
    ...overCeiling(
      'total-ceiling',
      'all the modules together',
      measurement.totalGzipBytes,
      budgets.total,
    ),
  ]

  for (const m of measurement.modules) {
    if (!m.read) continue
    const heavy =
      m.packages.find(
        (name) =>
          budgets.lazyPackages.packages.includes(name) &&
          !(
            name === '@cfworker/json-schema' &&
            m.read === 'preview' &&
            m.sources.some((s) => s.endsWith(PREVIEW))
          ),
      ) ??
      m.sources.find((source) =>
        /\/server\/src\/(?:mcp\/endpoint|ops\/(?:index|publish|create-draft|update-draft|trash|grants|menus|blocks|block-types|move|unpublish|schedule-unpublish)|db\/writes|http\/gateway|oauth\/grants)\.ts$/.test(
          source,
        ),
      )
    if (heavy)
      violations.push({
        rule: 'read-imports-write',
        message: `An RPC read loads ${heavy} through ${m.file}.`,
      })
  }
  for (const read of measurement.earlyReads) {
    violations.push({
      rule: 'chunk-cycle',
      message: `${read.file} reads ${read.names.join(', ')} while it is evaluated, from chunks that import it back (${read.cycle.join(', ')}): whichever chunk an isolate loads first runs before the others have set what it reads, and the Worker answers 500 or a handler is undefined. Read them inside a function, not at the top level of a module: ${read.statement}`,
    })
  }
  const withMaps = measurement.modules.some((module) => module.packages.length > 0)
  for (const name of budgets.lazyPackages.packages) {
    const inStartup = measurement.modules.filter(
      (module) => module.startup && module.packages.includes(name),
    )
    if (inStartup.length > 0) {
      violations.push({
        rule: 'not-lazy',
        message: `${name} is in the startup modules (${inStartup.map((module) => module.file).join(', ')}), so every cold start evaluates it. ${budgets.lazyPackages.reason}`,
      })
    } else if (!measurement.modules.some((module) => module.packages.includes(name))) {
      violations.push({
        rule: 'no-lazy-chunk',
        message: withMaps
          ? `${name} is in no module of the build, so nothing shows that it stays lazy: if it left the Worker, remove it from lazyPackages in budgets.json`
          : `the build has no source maps, so ${name} cannot be placed: build with --sourcemap hidden`,
      })
    }
  }
  for (const file of budgets.lazySources.files) {
    const holds = (module: ModuleSize) =>
      module.sources.some((source) => source.endsWith(`/${file}`))
    const inStartup = measurement.modules.filter((module) => module.startup && holds(module))
    if (inStartup.length > 0) {
      violations.push({
        rule: 'not-lazy',
        message: `${file} is in the startup modules (${inStartup.map((module) => module.file).join(', ')}), so every cold start evaluates it. ${budgets.lazySources.reason}`,
      })
    } else if (!measurement.modules.some(holds)) {
      violations.push({
        rule: 'no-lazy-chunk',
        message: withMaps
          ? `${file} is in no module of the build, so nothing shows that it stays lazy: if it left the Worker, remove it from lazySources in budgets.json`
          : `the build has no source maps, so ${file} cannot be placed: build with --sourcemap hidden`,
      })
    }
  }
  return violations
}

export function checkStartup(samples: readonly number[], budgets: Budgets): Violation[] {
  const ms = median(samples)
  if (ms <= budgets.startup.ms) return []
  return [
    {
      rule: 'startup-ceiling',
      message: `startup takes ${ms.toFixed(1)} ms, the median of ${samples.length} runs of wrangler check startup, over the ceiling of ${budgets.startup.ms} ms in budgets.json. ${budgets.startup.reason} Evaluate less when the Worker loads; raising the ceiling says why in its reason.`,
    },
  ]
}

export function checkRun(
  measurement: Measurement,
  startup: readonly number[] | null,
  budgets: Budgets,
): Violation[] {
  return [
    ...checkBudgets(measurement, budgets),
    ...(startup === null ? [] : checkStartup(startup, budgets)),
  ]
}

export function median(samples: readonly number[]): number {
  if (samples.length === 0) throw new RangeError('the median of nothing')
  const sorted = [...samples].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const high = sorted[middle]
  const low = sorted[middle - 1]
  if (high === undefined) throw new RangeError('the median of nothing')
  return sorted.length % 2 === 1 || low === undefined ? high : (low + high) / 2
}

export function parseStartupActive(output: string): number {
  const match = /Active:\s+([\d.]+) ms/.exec(output)
  const active = match?.[1] === undefined ? Number.NaN : Number(match[1])
  if (!Number.isFinite(active)) {
    throw new Error(`wrangler check startup printed no "Active: <n> ms" line:\n${output}`)
  }
  return active
}

const RUNS = 5

function measureStartup(root: string, workerDirectory: string, env: NodeJS.ProcessEnv): number[] {
  const samples: number[] = []
  for (let run = 0; run < RUNS; run++) {
    const result = spawnSync(
      join(root, 'node_modules/.bin/wrangler'),
      ['check', 'startup', '-c', 'wrangler.json', '--outfile', `startup-${run}.cpuprofile`],
      { cwd: workerDirectory, env, encoding: 'utf8', timeout: 120_000 },
    )
    if (result.status !== 0) {
      throw new Error(
        `wrangler check startup failed (${result.status ?? result.signal}):\n${result.stdout}${result.stderr}`,
      )
    }
    samples.push(parseStartupActive(result.stdout))
  }
  return samples
}

const COLD_RUNS = 3
const WARM_WRITES = 10
const FLOOR_REQUESTS = 5

export interface WriteCost {
  readonly fixture: string
  readonly cold: number
  readonly warm: number
  readonly warmMax: number
  readonly floor: number
}

const MCP_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  'mcp-protocol-version': '2026-07-28',
  'mcp-method': 'tools/call',
  'mcp-name': 'create_draft',
}

interface SeedStatement {
  bind(...values: unknown[]): SeedStatement
}
interface SeedDatabase {
  prepare(sql: string): SeedStatement
  batch(statements: SeedStatement[]): Promise<unknown>
}

async function measureWrites(root: string, workerDirectory: string): Promise<WriteCost> {
  const { createTestHarness } = await import('wrangler')
  const origin = 'http://localhost'
  const fixturePath = join(root, 'tests/fixtures/content/bench/long-post.md')
  const post = readFileSync(fixturePath, 'utf8')
  const cold: number[] = []
  const warm: number[] = []
  const floor: number[] = []
  for (let run = 0; run < COLD_RUNS; run++) {
    const server = createTestHarness({
      workers: [
        {
          configPath: join(workerDirectory, 'wrangler.json'),
          vars: { HOLLWARE_PUBLIC_URL: origin },
        },
      ],
    })
    try {
      await server.listen()
      await server.getWorker().applyD1Migrations('DB')
      const { DB } = await server.getWorker<{ DB: SeedDatabase }>().getEnv()
      const now = new Date().toISOString()
      const owner = newId('usr')
      const token = generatePersonalToken()
      await DB.batch([
        DB.prepare('INSERT INTO sites (id, created_at, updated_at) VALUES (?1, ?2, ?2)').bind(
          'playground',
          now,
        ),
        DB.prepare(
          "INSERT INTO users (id, name, role, created_at, updated_at) VALUES (?1, 'Owner', 'owner', ?2, ?2)",
        ).bind(owner, now),
        DB.prepare(
          "INSERT INTO members (id, site_id, user_id, role, created_at, updated_at) VALUES (?1, 'playground', ?2, 'owner', ?3, ?3)",
        ).bind(newId('mbr'), owner, now),
        DB.prepare(
          "INSERT INTO tokens (id, site_id, user_id, label, hash, scopes, created_at, updated_at) VALUES (?1, 'playground', ?2, 'budget', ?3, ?4, ?5, ?5)",
        ).bind(
          newId('tok'),
          owner,
          await hashPersonalToken(token),
          JSON.stringify(['content:read', 'content:write', 'content:publish', 'schema:admin']),
          now,
        ),
      ])

      const write = async (n: number): Promise<number> => {
        const markdown = post.replace(
          'translationGroup: long-post\n',
          `translationGroup: long-post-${n}\n`,
        )
        if (markdown === post) {
          throw new Error('the fixture has no "translationGroup: long-post" line')
        }
        const started = performance.now()
        const response = await server.fetch(`${origin}/mcp`, {
          method: 'POST',
          headers: { ...MCP_HEADERS, authorization: `Bearer ${token}` },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: 'create_draft',
              arguments: { collection: 'blog', locale: 'en', slug: `long-post-${n}`, markdown },
              _meta: {
                'io.modelcontextprotocol/protocolVersion': '2026-07-28',
                'io.modelcontextprotocol/clientInfo': { name: 'check-budgets', version: '0.0.0' },
                'io.modelcontextprotocol/clientCapabilities': {},
              },
            },
          }),
        })
        const text = await response.text()
        const elapsed = performance.now() - started
        if (response.status !== 200 || !text.includes('"outcome":"saved"')) {
          throw new Error(`create_draft was not saved (${response.status}): ${text.slice(0, 300)}`)
        }
        return elapsed
      }

      cold.push(await write(0))
      for (let n = 1; n <= WARM_WRITES; n++) warm.push(await write(n))
      for (let n = 0; n < FLOOR_REQUESTS; n++) {
        const started = performance.now()
        const response = await server.fetch(`${origin}/health`)
        await response.text()
        floor.push(performance.now() - started)
      }
    } finally {
      await server.close()
    }
  }
  return {
    fixture: relative(root, fixturePath),
    cold: median(cold),
    warm: median(warm),
    warmMax: Math.max(...warm),
    floor: median(floor),
  }
}

function findWorkerDirectory(outDir: string): string {
  const found = readdirSync(outDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(outDir, entry.name, 'wrangler.json')))
    .map((entry) => join(outDir, entry.name))
  const [only, ...others] = found
  if (only === undefined || others.length > 0) {
    throw new Error(`expected one Worker in the build at ${outDir}, found ${found.length}`)
  }
  return only
}

function buildPlayground(root: string, outDir: string, env: NodeJS.ProcessEnv): string {
  const result = spawnSync(
    join(root, 'node_modules/.bin/vp'),
    ['build', '--sourcemap', 'hidden', '--manifest', '--outDir', outDir],
    { cwd: join(root, 'apps/playground'), env, encoding: 'utf8', timeout: 300_000 },
  )
  if (result.status !== 0) {
    throw new Error(
      `vp build failed (${result.status ?? result.signal}):\n${result.stdout}${result.stderr}`,
    )
  }
  return findWorkerDirectory(outDir)
}

function buildAdmin(root: string, outDir: string, env: NodeJS.ProcessEnv): string {
  const result = spawnSync(
    join(root, 'node_modules/.bin/vp'),
    ['build', '--config', 'vite.app.config.ts', '--outDir', outDir],
    { cwd: join(root, 'packages/admin'), env, encoding: 'utf8', timeout: 300_000 },
  )
  if (result.status !== 0) {
    throw new Error(
      `vp build of the admin failed (${result.status ?? result.signal}):\n${result.stdout}${result.stderr}`,
    )
  }
  return outDir
}

function report(measurement: Measurement, budgets: Budgets): string {
  const width = Math.max(...measurement.modules.map((module) => module.file.length))
  const lines = measurement.modules.map(
    (module) =>
      `  ${module.file.padEnd(width)}  ${String(module.bytes).padStart(9)} B  ${kib(module.gzipBytes).padStart(11)}  ${module.startup ? 'startup' : 'lazy'}`,
  )
  return [
    `Modules of the built Worker (gzipped one by one):`,
    ...lines,
    '',
    `  main module and startup imports  ${kib(measurement.startupGzipBytes)}  (ceiling ${budgets.main.gzipKiB} KiB)`,
    `  all modules together             ${kib(measurement.totalGzipBytes)}  (ceiling ${budgets.total.gzipKiB} KiB)`,
  ].join('\n')
}

export async function main(root: string, argv: readonly string[]): Promise<number> {
  const sizesOnly = argv.includes('--sizes-only')
  const budgets = parseBudgets(readFileSync(join(root, 'budgets.json'), 'utf8'))
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' }
  const outDir = mkdtempSync(join(tmpdir(), 'check-budgets-'))
  try {
    const workerDirectory = buildPlayground(root, outDir, env)
    const measurement = measureBuild(workerDirectory, true)
    const startup = sizesOnly ? null : measureStartup(root, workerDirectory, env)
    const admin = measureAdmin(buildAdmin(root, join(outDir, 'admin'), env))
    const ofWorker = checkRun(measurement, startup, budgets)
    const violations = [...ofWorker, ...checkAdmin(admin, budgets)]
    console.log(report(measurement, budgets))
    console.log(
      `  admin: ${kib(admin.entryGzipBytes)} before its first screen (ceiling ${budgets.adminEntry.gzipKiB} KiB), ${kib(admin.totalGzipBytes)} in all (ceiling ${budgets.admin.gzipKiB} KiB)`,
    )
    if (ofWorker.every((violation) => violation.rule === 'startup-ceiling')) {
      const lazy = measurement.modules.filter((module) => !module.startup).length
      console.log(
        `  ${budgets.lazyPackages.packages.join(' and ')} and ${budgets.lazySources.files.length} sources of Hollware sit in ${lazy} lazy chunks, none in the startup modules`,
      )
    }
    if (startup !== null) {
      console.log(
        `\nStartup, active time of \`wrangler check startup\`, ${RUNS} runs: median ${median(startup).toFixed(1)} ms (${startup.map((ms) => ms.toFixed(1)).join(', ')}) (ceiling ${budgets.startup.ms} ms)`,
      )
    }
    for (const violation of violations)
      console.error(`FAIL ${violation.rule}: ${violation.message}`)

    if (!sizesOnly) {
      const cost = await measureWrites(root, workerDirectory)
      console.log(
        [
          `Write of ${cost.fixture} (2,027 words), create_draft through the built Worker, local D1:`,
          `  cold  ${cost.cold.toFixed(1)} ms  (the first request of a fresh Worker, median of ${COLD_RUNS})`,
          `  warm  ${cost.warm.toFixed(1)} ms  (median of ${COLD_RUNS * WARM_WRITES}, slowest ${cost.warmMax.toFixed(1)} ms)`,
          `  floor ${cost.floor.toFixed(1)} ms  (GET /health, median of ${COLD_RUNS * FLOOR_REQUESTS}: what a request costs through the harness)`,
          '  Request time seen from outside, an upper bound of the CPU time of the write; no ceiling: `vp run bench` holds the CPU of the pipeline.',
        ].join('\n'),
      )
    }
    return violations.length === 0 ? 0 : 1
  } finally {
    rmSync(outDir, { recursive: true, force: true })
  }
}

const invoked = process.argv[1]
if (invoked !== undefined && pathToFileURL(resolve(invoked)).href === import.meta.url) {
  main(resolve(import.meta.dirname, '..'), process.argv.slice(2)).then(
    (code) => {
      process.exit(code)
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error)
      process.exit(1)
    },
  )
}
