import { posix } from 'node:path'
import type { ESTree } from 'vite-plus'
import { parseSync, Visitor } from 'vite-plus'
import {
  chainRoot,
  identifierRoles,
  memberName,
  patternIdentifiers,
  type Reference,
} from '../support/ast.ts'
import type { Bindings, Origin } from '../support/bindings.ts'
import { lineAt } from '../support/source.ts'
import type { TextFile, Violation } from './types.ts'

export interface TestBarInput {
  tests: readonly TextFile[]
  bindings: Bindings
}

export interface DerivedExpectedInput extends TestBarInput {
  allowed: readonly string[]
}

export interface OwnMocksInput extends TestBarInput {
  packages: readonly string[]
}

type FunctionNode = ESTree.Function | ESTree.ArrowFunctionExpression

interface Source {
  path: string
  text: string
  functions: FunctionNode[]
  named: Map<number, FunctionNode>
  definitions: FunctionNode[]
  initializers: Map<number, ESTree.Expression>
  constants: Map<number, ESTree.Expression>
  contexts: Map<number, string>
  invoked: Set<number>
  titles: Map<FunctionNode, string>
  calls: ESTree.CallExpression[]
  references: Reference[]
  effects: { start: number }[]
  objects: Set<number>
  imports: ESTree.ImportDeclaration[]
}

interface Region {
  source: Source
  node: FunctionNode
}

interface Assertion {
  start: number
  matcher: string
  negated: boolean
  actual: ESTree.Expression | undefined
  expected: ESTree.Expression | undefined
}

interface Reached {
  assertions: Assertion[]
  strong: boolean
}

const CONTEXT_FIXTURES: ReadonlySet<string> = new Set(['expect'])

const DERIVED_PROPERTIES: ReadonlySet<string> = new Set(['length', 'size'])

const SOURCE_EXTENSION = /\.[cm]?[jt]sx?$/

const FRAMEWORKS = /^(?:vitest|@vitest\/.+|vite-plus|playwright|@playwright\/test)$/

const TEST_CASES: ReadonlySet<string> = new Set(['it', 'test'])

const EACH_HOOKS: ReadonlySet<string> = new Set(['beforeEach', 'afterEach'])

const EXPECT: ReadonlySet<string> = new Set(['expect'])

const VI: ReadonlySet<string> = new Set(['vi'])

const ASSERT: ReadonlySet<string> = new Set(['assert'])

const MODIFIERS: ReadonlySet<string> = new Set(['not', 'resolves', 'rejects'])

const WEAK: ReadonlySet<string> = new Set(['toBeDefined', 'toBeTruthy', 'toBeFalsy'])

const WEAK_NEGATED: ReadonlySet<string> = new Set([
  'toBeNull',
  'toBeUndefined',
  'toBeTruthy',
  'toBeFalsy',
])

const DERIVED_MATCHERS: ReadonlySet<string> = new Set([
  'toBe',
  'toEqual',
  'toStrictEqual',
  'toMatchObject',
  'toContain',
  'toContainEqual',
])

const EQUALITY: ReadonlySet<string> = new Set(['toBe', 'toEqual', 'toStrictEqual', 'toMatchObject'])

const NOT_PRODUCTION =
  /(?:^|\/)(?:tests?|support|fixtures|__tests__|e2e|bench)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/

const POSITION_KEYS: ReadonlySet<string> = new Set(['start', 'end', 'range', 'loc', 'parent'])

function bare(node: ESTree.Expression): ESTree.Expression {
  switch (node.type) {
    case 'ParenthesizedExpression':
    case 'TSNonNullExpression':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'ChainExpression':
      return bare(node.expression)
    default:
      return node
  }
}

function unwrap(node: ESTree.Expression): ESTree.Expression {
  switch (node.type) {
    case 'ParenthesizedExpression':
    case 'TSNonNullExpression':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'ChainExpression':
      return unwrap(node.expression)
    case 'AwaitExpression':
      return unwrap(node.argument)
    default:
      return node
  }
}

function argument(node: ESTree.Argument | undefined): ESTree.Expression | undefined {
  return node === undefined || node.type === 'SpreadElement' ? undefined : node
}

function isFunction(node: ESTree.Node): node is FunctionNode {
  return (
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'FunctionExpression' ||
    node.type === 'FunctionDeclaration'
  )
}

const contains = (outer: { start: number; end: number }, at: number): boolean =>
  at >= outer.start && at < outer.end

function within<T extends { start: number }>(sorted: readonly T[], from: number, to: number): T[] {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = (low + high) >> 1
    if ((sorted[middle]?.start ?? 0) < from) low = middle + 1
    else high = middle
  }
  const found: T[] = []
  for (let index = low; index < sorted.length; index += 1) {
    const item = sorted[index]
    if (item === undefined || item.start >= to) break
    found.push(item)
  }
  return found
}

function parse(path: string, text: string): Source {
  const { program } = parseSync(path, text)
  const source: Source = {
    path,
    text,
    functions: [],
    named: new Map(),
    definitions: [],
    initializers: new Map(),
    constants: new Map(),
    contexts: new Map(),
    invoked: new Set(),
    titles: new Map(),
    calls: [],
    references: identifierRoles(program).references.sort((a, b) => a.start - b.start),
    effects: [],
    objects: new Set(),
    imports: [],
  }
  const define = (name: ESTree.BindingIdentifier, node: FunctionNode): void => {
    source.named.set(name.start, node)
    source.titles.set(node, name.name)
    source.definitions.push(node)
  }
  const visit = (node: FunctionNode): void => {
    source.functions.push(node)
    const first = node.params[0]
    if (first?.type !== 'ObjectPattern') return
    for (const property of first.properties) {
      if (property.type !== 'Property' || property.computed || property.key.type !== 'Identifier') {
        continue
      }
      const value =
        property.value.type === 'AssignmentPattern' ? property.value.left : property.value
      if (value.type === 'Identifier' && CONTEXT_FIXTURES.has(property.key.name)) {
        source.contexts.set(value.start, property.key.name)
      }
    }
  }
  const invoke = (callee: ESTree.Expression, args: readonly ESTree.Argument[]): void => {
    for (const node of [callee, ...args]) {
      if (node.type === 'SpreadElement') continue
      const value = unwrap(node)
      if (value.type === 'Identifier') source.invoked.add(value.start)
    }
  }
  new Visitor({
    CallExpression(node) {
      source.calls.push(node)
      source.effects.push(node)
      invoke(node.callee, node.arguments)
    },
    NewExpression(node) {
      source.effects.push(node)
      invoke(node.callee, node.arguments)
    },
    VariableDeclaration(node) {
      if (node.kind !== 'const') return
      for (const declarator of node.declarations) {
        if (declarator.id.type === 'Identifier' && declarator.init !== null) {
          source.constants.set(declarator.id.start, declarator.init)
        }
      }
    },
    AwaitExpression(node) {
      source.effects.push(node)
    },
    MemberExpression(node) {
      const object = unwrap(node.object)
      if (object.type === 'Identifier') source.objects.add(object.start)
    },
    ImportDeclaration(node) {
      source.imports.push(node)
    },
    FunctionDeclaration(node) {
      visit(node)
      if (node.id !== null) define(node.id, node)
    },
    FunctionExpression: visit,
    ArrowFunctionExpression: visit,
    VariableDeclarator(node) {
      if (node.init === null) return
      for (const name of patternIdentifiers(node.id)) source.initializers.set(name.start, node.init)
      if (node.id.type !== 'Identifier') return
      const init = unwrap(node.init)
      if (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression') {
        define(node.id, init)
      }
    },
  }).visit(program)
  source.calls.sort((a, b) => a.start - b.start)
  source.effects.sort((a, b) => a.start - b.start)
  source.definitions.sort((a, b) => a.start - b.start)
  return source
}

class Workspace {
  private readonly sources = new Map<string, Source | undefined>()
  private readonly reached = new Map<FunctionNode, Reached>()

  readonly bindings: Bindings

  constructor(bindings: Bindings, tests: readonly TextFile[]) {
    this.bindings = bindings
    for (const file of tests) this.sources.set(file.path, parse(file.path, file.text))
  }

  source(path: string): Source | undefined {
    if (this.sources.has(path)) return this.sources.get(path)
    const text = this.bindings.text(path)
    const source = text === undefined ? undefined : parse(path, text)
    this.sources.set(path, source)
    return source
  }

  origin(source: Source, node: Reference): Origin {
    return this.bindings.origin(source.path, node.start)
  }

  definition(origin: Origin): Region | undefined {
    if (origin.kind !== 'source' || origin.at === undefined) return undefined
    const source = this.source(origin.file)
    const node = source?.named.get(origin.at)
    return source === undefined || node === undefined ? undefined : { source, node }
  }

  initializer(origin: Origin): { source: Source; init: ESTree.Expression } | undefined {
    if (origin.kind !== 'source' || origin.at === undefined) return undefined
    const source = this.source(origin.file)
    const init = source?.initializers.get(origin.at)
    return source === undefined || init === undefined ? undefined : { source, init }
  }

  frameworkName(source: Source, node: ESTree.Expression, depth = 0): string | undefined {
    const value = unwrap(node)
    if (depth > 8) return undefined
    if (value.type === 'MemberExpression') {
      const root = chainRoot(value.object)
      if (value.computed || root === undefined) return undefined
      const held = this.origin(source, root)
      if (held.kind !== 'module' || !FRAMEWORKS.test(held.module)) return undefined
      const origin = this.bindings.member(source.path, value.property.start)
      return origin.kind === 'module' && FRAMEWORKS.test(origin.module) ? origin.name : undefined
    }
    if (value.type !== 'Identifier') return undefined
    const origin = this.origin(source, value)
    if (origin.kind === 'module') return FRAMEWORKS.test(origin.module) ? origin.name : undefined
    if (origin.kind !== 'source' || origin.at === undefined) return undefined
    const context = this.source(origin.file)?.contexts.get(origin.at)
    if (context !== undefined) return context
    const held = this.initializer(origin)
    return held === undefined ? undefined : this.frameworkName(held.source, held.init, depth + 1)
  }

  isFramework(source: Source, node: ESTree.Expression, names: ReadonlySet<string>): boolean {
    return names.has(this.frameworkName(source, node) ?? '')
  }

  inChain(source: Source, node: ESTree.Expression, names: ReadonlySet<string>, depth = 0): boolean {
    if (depth > 8) return false
    if (this.isFramework(source, node, names)) return true
    const value = unwrap(node)
    switch (value.type) {
      case 'MemberExpression':
        return this.inChain(source, value.object, names, depth)
      case 'CallExpression':
        return this.inChain(source, value.callee, names, depth)
      case 'TaggedTemplateExpression':
        return this.inChain(source, value.tag, names, depth)
      case 'Identifier': {
        const held = this.initializer(this.origin(source, value))
        return held !== undefined && this.inChain(held.source, held.init, names, depth + 1)
      }
      default:
        return false
    }
  }

  isTestFunction(source: Source, callee: ESTree.Expression): boolean {
    return this.inChain(source, callee, TEST_CASES)
  }

  isExpect(source: Source, callee: ESTree.Expression): boolean {
    const node = unwrap(callee)
    if (this.isFramework(source, node, EXPECT)) return true
    return (
      node.type === 'MemberExpression' &&
      ['soft', 'poll'].includes(memberName(node) ?? '') &&
      this.isFramework(source, node.object, EXPECT)
    )
  }

  assertionOf(source: Source, node: ESTree.CallExpression): Assertion | undefined {
    const callee = unwrap(node.callee)
    if (callee.type !== 'MemberExpression') return undefined
    const matcher = memberName(callee)
    if (matcher === undefined || MODIFIERS.has(matcher)) return undefined
    let negated = false
    let object = unwrap(callee.object)
    while (object.type === 'MemberExpression') {
      const modifier = memberName(object)
      if (modifier === undefined || !MODIFIERS.has(modifier)) return undefined
      if (modifier === 'not') negated = !negated
      object = unwrap(object.object)
    }
    if (object.type !== 'CallExpression' || !this.isExpect(source, object.callee)) return undefined
    return {
      start: node.start,
      matcher,
      negated,
      actual: argument(object.arguments[0]),
      expected: argument(node.arguments[0]),
    }
  }

  isStrongCall(source: Source, node: ESTree.CallExpression): boolean {
    if (this.inChain(source, node.callee, ASSERT)) return true
    const root = chainRoot(node.callee)
    if (root === undefined) return false
    const origin = this.origin(source, root)
    if (origin.kind !== 'module') return false
    if (FRAMEWORKS.test(origin.module)) return origin.name === 'assert'
    if (origin.module === 'expect-type') return true
    return origin.module === '@types/node' && /^assert(?:\/|\.d\.ts$)/.test(origin.entry)
  }

  callback(source: Source, node: ESTree.Argument | undefined): Region | undefined {
    if (node === undefined || node.type === 'SpreadElement') return undefined
    const value = unwrap(node)
    if (isFunction(value)) return { source, node: value }
    if (value.type !== 'Identifier') return undefined
    return this.definition(this.origin(source, value))
  }

  lastCallback(source: Source, node: ESTree.CallExpression): Region | undefined {
    for (let index = node.arguments.length - 1; index >= 1; index -= 1) {
      const found = this.callback(source, node.arguments[index])
      if (found !== undefined) return found
    }
    return undefined
  }

  executed(region: Region, at: number): boolean {
    if (!contains(region.node, at)) return false
    return !within(region.source.definitions, region.node.start + 1, at + 1).some(
      (definition) => definition !== region.node && contains(definition, at),
    )
  }

  reach(roots: readonly Region[]): Reached {
    const assertions: Assertion[] = []
    let strong = false
    const queue = [...roots]
    const seen = new Set<FunctionNode>()
    for (let region = queue.shift(); region !== undefined; region = queue.shift()) {
      if (seen.has(region.node)) continue
      seen.add(region.node)
      const own = this.reachedIn(region)
      assertions.push(...own.assertions)
      strong ||= own.strong
      for (const reference of within(
        region.source.references,
        region.node.start,
        region.node.end,
      )) {
        if (!region.source.invoked.has(reference.start)) continue
        if (!this.executed(region, reference.start)) continue
        const target = this.definition(this.origin(region.source, reference))
        if (target !== undefined && !seen.has(target.node)) queue.push(target)
      }
    }
    return { assertions, strong }
  }

  private reachedIn(region: Region): Reached {
    const cached = this.reached.get(region.node)
    if (cached !== undefined) return cached
    const assertions: Assertion[] = []
    let strong = false
    for (const call of within(region.source.calls, region.node.start, region.node.end)) {
      if (!this.executed(region, call.start)) continue
      const assertion = this.assertionOf(region.source, call)
      if (assertion !== undefined) assertions.push(assertion)
      else if (this.isStrongCall(region.source, call)) strong = true
    }
    const found = { assertions, strong }
    this.reached.set(region.node, found)
    return found
  }
}

function titleOf(node: ESTree.Argument | undefined): string {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node?.type === 'TemplateLiteral') return node.quasis.map((quasi) => quasi.value.raw).join('…')
  return '(untitled)'
}

interface TestCase {
  title: string
  line: number
  start: number
  end: number
  body: Region
}

interface Hook {
  scope: { start: number; end: number }
  body: Region
}

function enclosing(source: Source, at: number, program: number): { start: number; end: number } {
  let best = { start: 0, end: program }
  for (const node of source.functions) {
    if (contains(node, at) && node.start >= best.start && node.end <= best.end) best = node
  }
  return best
}

function testsAndHooks(workspace: Workspace, source: Source): { tests: TestCase[]; hooks: Hook[] } {
  const tests: TestCase[] = []
  const hooks: Hook[] = []
  for (const call of source.calls) {
    if (workspace.isFramework(source, call.callee, EACH_HOOKS)) {
      const body = workspace.callback(source, call.arguments[0])
      if (body !== undefined) {
        hooks.push({ scope: enclosing(source, call.start, source.text.length), body })
      }
      continue
    }
    if (!workspace.isTestFunction(source, call.callee)) continue
    const body = workspace.lastCallback(source, call)
    if (body === undefined) continue
    tests.push({
      title: titleOf(call.arguments[0]),
      line: lineAt(source.text, call.start),
      start: call.start,
      end: call.end,
      body,
    })
  }
  return { tests, hooks }
}

function isWeak(assertion: Assertion): boolean {
  if (assertion.negated) return WEAK_NEGATED.has(assertion.matcher)
  return WEAK.has(assertion.matcher) || assertion.matcher === 'toHaveBeenCalled'
}

function formOf(assertion: Assertion): string {
  return `${assertion.negated ? 'not.' : ''}${assertion.matcher}()`
}

function onlyWeak(reached: Reached): boolean {
  return !reached.strong && reached.assertions.length > 0 && reached.assertions.every(isWeak)
}

const workspaces = new WeakMap<Bindings, { tests: readonly TextFile[]; workspace: Workspace }>()

function workspaceOf(input: TestBarInput): Workspace {
  const held = workspaces.get(input.bindings)
  if (held?.tests === input.tests) return held.workspace
  const workspace = new Workspace(input.bindings, input.tests)
  workspaces.set(input.bindings, { tests: input.tests, workspace })
  return workspace
}

export function checkWeakAssertions(input: TestBarInput): Violation[] {
  const workspace = workspaceOf(input)
  const violations: Violation[] = []
  for (const file of input.tests) {
    const source = workspace.source(file.path)
    if (source === undefined) continue
    const { tests, hooks } = testsAndHooks(workspace, source)
    for (const test of tests) {
      const own = workspace.reach([test.body])
      const around = workspace.reach(
        hooks.filter((hook) => contains(hook.scope, test.start)).map((hook) => hook.body),
      )
      const judged = own.strong || own.assertions.length > 0 ? own : around
      if (!onlyWeak(judged)) continue
      const forms = [...new Set(judged.assertions.map(formOf))].join(', ')
      const where = judged === own ? '' : ', all in the hooks around it,'
      violations.push({
        rule: 'test-bar/weak-assertion',
        file: file.path,
        message: `line ${test.line}, "${test.title}": its only assertions${where} are ${forms}, which hold for almost any value: assert the exact value the code must produce`,
      })
    }
  }
  return violations
}

function sameExpression(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
    return false
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false
  const keys = Object.keys(left).filter((key) => !POSITION_KEYS.has(key))
  const others = Object.keys(right).filter((key) => !POSITION_KEYS.has(key))
  if (keys.length !== others.length) return false
  return keys.every((key) => sameExpression(Reflect.get(left, key), Reflect.get(right, key)))
}

const isProduction = (path: string): boolean => !NOT_PRODUCTION.test(path)

interface ProductionCall {
  key: string
  callee: string
  canonical: string
}

function declaredName(workspace: Workspace, origin: Origin, fallback: string): string {
  if (origin.kind !== 'source' || origin.at === undefined) return fallback
  const text = workspace.source(origin.file)?.text ?? ''
  return /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(text.slice(origin.at))?.[0] ?? fallback
}

function productionCallee(
  workspace: Workspace,
  source: Source,
  node: ESTree.CallExpression,
): ProductionCall | undefined {
  const callee = unwrap(node.callee)
  const named = (origin: Origin, fallback: string): ProductionCall | undefined =>
    origin.kind === 'source' && isProduction(origin.file)
      ? {
          key: `${origin.file}#${origin.at ?? fallback}`,
          callee: source.text.slice(callee.start, callee.end),
          canonical: declaredName(workspace, origin, fallback),
        }
      : undefined
  if (callee.type === 'Identifier') return named(workspace.origin(source, callee), callee.name)
  if (callee.type !== 'MemberExpression' || callee.computed) return undefined
  const object = unwrap(callee.object)
  const property = memberName(callee) ?? ''
  if (object.type === 'Identifier') {
    const origin = workspace.origin(source, object)
    if (origin.kind === 'source' && origin.at === undefined) return named(origin, property)
  }
  return named(workspace.bindings.member(source.path, callee.property.start), property)
}

interface Computed {
  call: ProductionCall
  via: string[]
}

const bindingKey = (origin: Origin, name: string): string | undefined =>
  origin.kind === 'source' ? `${origin.file}#${origin.at ?? name}` : undefined

function pathKey(
  workspace: Workspace,
  source: Source,
  expression: ESTree.Expression,
): string | undefined {
  const node = unwrap(expression)
  const root = chainRoot(node)
  if (root === undefined) return undefined
  const key = bindingKey(workspace.origin(source, root), root.name)
  if (key === undefined) return undefined
  return `${key}${source.text.slice(root.end, node.end).replace(/\s+/g, '')}`
}

function isWrapper(workspace: Workspace, source: Source, callee: ESTree.Expression): boolean {
  const root = chainRoot(unwrap(callee))
  return root !== undefined && workspace.origin(source, root).kind !== 'source'
}

function computedBy(workspace: Workspace, source: Source, node: ESTree.Expression): Computed[] {
  const found: Computed[] = []
  const seen = new Set<ESTree.Expression>()
  const walk = (
    expression: ESTree.Expression | null,
    via: readonly string[],
    follow = true,
  ): void => {
    if (expression === null) return
    const node = unwrap(expression)
    switch (node.type) {
      case 'CallExpression': {
        const call = productionCallee(workspace, source, node)
        if (call !== undefined) {
          found.push({ call, via: [...via] })
          return
        }
        const callee = unwrap(node.callee)
        if (callee.type === 'MemberExpression') walk(callee.object, via)
        if (!isWrapper(workspace, source, node.callee)) return
        for (const each of node.arguments) walk(argument(each) ?? null, via)
        return
      }
      case 'NewExpression':
        if (!isWrapper(workspace, source, node.callee)) return
        for (const each of node.arguments) walk(argument(each) ?? null, via)
        return
      case 'MemberExpression': {
        const path = pathKey(workspace, source, node)
        const derived = DERIVED_PROPERTIES.has(memberName(node) ?? '')
        walk(node.object, path === undefined ? via : [...via, path], derived)
        return
      }
      case 'ArrayExpression':
        for (const element of node.elements) {
          walk(element?.type === 'SpreadElement' ? element.argument : element, via)
        }
        return
      case 'ObjectExpression':
        for (const property of node.properties) {
          walk(property.type === 'SpreadElement' ? property.argument : property.value, via)
        }
        return
      case 'TemplateLiteral':
        for (const part of node.expressions) walk(part, via)
        return
      case 'ConditionalExpression':
        walk(node.consequent, via)
        walk(node.alternate, via)
        return
      case 'LogicalExpression':
      case 'BinaryExpression':
        if (node.left.type !== 'PrivateIdentifier') walk(node.left, via)
        walk(node.right, via)
        return
      case 'UnaryExpression':
        walk(node.argument, via)
        return
      case 'Identifier': {
        if (!follow) return
        const origin = workspace.origin(source, node)
        const key = bindingKey(origin, node.name)
        if (origin.kind !== 'source' || origin.file !== source.path || key === undefined) return
        const init = source.initializers.get(origin.at ?? -1)
        if (init === undefined || seen.has(init)) return
        seen.add(init)
        walk(init, [...via, key])
        return
      }
      default:
    }
  }
  walk(node, [])
  return found
}

function exercisedBy(workspace: Workspace, source: Source, node: ESTree.Expression): Set<string> {
  const found = new Set<string>()
  const seen = new Set<ESTree.Expression>()
  const walk = (expression: ESTree.Expression): void => {
    if (seen.has(expression)) return
    seen.add(expression)
    for (const call of within(source.calls, expression.start, expression.end)) {
      const production = productionCallee(workspace, source, call)
      if (production !== undefined) found.add(production.key)
    }
    for (const reference of within(source.references, expression.start, expression.end)) {
      const origin = workspace.origin(source, reference)
      if (origin.kind !== 'source' || origin.file !== source.path) continue
      const init = source.initializers.get(origin.at ?? -1)
      if (init !== undefined) walk(init)
    }
  }
  walk(node)
  return found
}

function resolveAlias(
  workspace: Workspace,
  source: Source,
  node: ESTree.Expression,
  depth = 0,
): ESTree.Expression {
  const value = bare(node)
  if (value.type !== 'Identifier' || depth > 8) return value
  const origin = workspace.origin(source, value)
  if (origin.kind !== 'source' || origin.file !== source.path || origin.at === undefined) {
    return value
  }
  const init = source.constants.get(origin.at)
  if (init === undefined) return value
  const target = bare(init)
  if (target.type !== 'Identifier') return value
  const held = workspace.origin(source, target)
  const mutable =
    held.kind === 'source' &&
    held.file === source.path &&
    held.at !== undefined &&
    !source.constants.has(held.at)
  if (mutable) return value
  return resolveAlias(workspace, source, init, depth + 1)
}

function ownerOf(source: Source, tests: readonly TestCase[], at: number): string {
  let test: TestCase | undefined
  for (const each of tests) {
    if (contains(each, at) && (test === undefined || each.start >= test.start)) test = each
  }
  if (test !== undefined) return test.title
  let helper: FunctionNode | undefined
  for (const node of source.functions) {
    if (!contains(node, at) || !source.titles.has(node)) continue
    if (helper === undefined || node.start >= helper.start) helper = node
  }
  return helper === undefined ? '(module)' : (source.titles.get(helper) ?? '(module)')
}

const COUNTED = /^(.+ > .+ > .+) ×([1-9]\d*)$/

export function checkDerivedExpected(input: DerivedExpectedInput): Violation[] {
  const workspace = workspaceOf(input)
  const violations: Violation[] = []
  const stale = (message: string): void => {
    violations.push({
      rule: 'test-bar/stale-exception',
      file: 'tests/guards/exceptions.ts',
      message: `DERIVED_EXPECTED: ${message}`,
    })
  }
  const allowed = new Map<string, number>()
  for (const value of input.allowed) {
    const counted = COUNTED.exec(value)
    if (counted?.[1] === undefined) {
      stale(
        `${value} does not name its test and callee, or how many expected values it allows: write it as "<file> > <test> > <callee> ×<count>"`,
      )
      continue
    }
    if (allowed.has(counted[1])) {
      stale(`${counted[1]} is listed twice: keep one entry, with the count of both`)
      continue
    }
    allowed.set(counted[1], Number(counted[2]))
  }
  const found = new Map<string, number>()
  for (const source of supportClosure(workspace, input.tests)) {
    const { tests } = testsAndHooks(workspace, source)
    const assertions = source.calls.flatMap((call) => {
      const assertion = workspace.assertionOf(source, call)
      if (assertion === undefined || assertion.negated) return []
      if (!DERIVED_MATCHERS.has(assertion.matcher)) return []
      const { actual, expected } = assertion
      return actual === undefined || expected === undefined ? [] : [{ assertion, actual, expected }]
    })
    const verified = new Set<string>()
    for (const { assertion, actual, expected } of assertions) {
      if (!EQUALITY.has(assertion.matcher)) continue
      if (computedBy(workspace, source, expected).length > 0) continue
      const key = pathKey(workspace, source, actual)
      if (key !== undefined) verified.add(key)
    }
    for (const { assertion, actual, expected } of assertions) {
      const line = lineAt(source.text, assertion.start)
      const shown = source.text.slice(expected.start, expected.end)
      if (
        sameExpression(
          resolveAlias(workspace, source, actual),
          resolveAlias(workspace, source, expected),
        )
      ) {
        if (!EQUALITY.has(assertion.matcher)) continue
        if (within(source.effects, expected.start, expected.end).length > 0) continue
        violations.push({
          rule: 'test-bar/derived-expected',
          file: source.path,
          message: `line ${line}: expects ${shown} to equal itself, which no change of the code can fail: write the value it must be`,
        })
        continue
      }
      const exercised = exercisedBy(workspace, source, actual)
      const reported = new Set<string>()
      for (const { call: production, via } of computedBy(workspace, source, expected)) {
        if (exercised.has(production.key)) continue
        if (via.some((key) => verified.has(key))) continue
        if (reported.has(production.canonical)) continue
        reported.add(production.canonical)
        const key = `${source.path} > ${ownerOf(source, tests, assertion.start)} > ${production.canonical}`
        found.set(key, (found.get(key) ?? 0) + 1)
        if ((found.get(key) ?? 0) <= (allowed.get(key) ?? 0)) continue
        violations.push({
          rule: 'test-bar/derived-expected',
          file: source.path,
          message: `line ${line}: the expected value ${shown} is computed by ${production.callee}, of the code under test, the way the code computes it: write a literal or a worked example`,
        })
      }
    }
  }
  for (const [key, count] of allowed) {
    const seen = found.get(key) ?? 0
    if (seen >= count) continue
    stale(
      seen === 0
        ? `${key} no longer derives an expected value: remove it, so the list only shrinks`
        : `${key} derives ${seen} expected values, not ${count}: lower its count to ${seen}, so the list only shrinks`,
    )
  }
  return violations
}

const MOCKS: ReadonlySet<string> = new Set(['mock', 'doMock'])

function isOwnSpecifier(specifier: string, packages: readonly string[]): boolean {
  if (/^[./#]/.test(specifier)) return true
  return packages.some((name) => specifier === name || specifier.startsWith(`${name}/`))
}

function specifierOf(
  workspace: Workspace,
  source: Source,
  node: ESTree.Argument | undefined,
  depth = 0,
): string | undefined {
  if (node === undefined || node.type === 'SpreadElement' || depth > 8) return undefined
  const value = unwrap(node)
  if (value.type === 'Literal' && typeof value.value === 'string') return value.value
  if (value.type === 'TemplateLiteral' && value.expressions.length === 0) {
    return value.quasis[0]?.value.cooked ?? undefined
  }
  if (value.type === 'ImportExpression') return specifierOf(workspace, source, value.source, depth)
  if (value.type !== 'Identifier') return undefined
  const held = workspace.initializer(workspace.origin(source, value))
  return held === undefined ? undefined : specifierOf(workspace, held.source, held.init, depth + 1)
}

function relativeFile(workspace: Workspace, from: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined
  const base = posix.normalize(posix.join(posix.dirname(from), specifier))
  return [base, `${base}.ts`, `${base}/index.ts`].find(
    (candidate) => workspace.source(candidate) !== undefined,
  )
}

function supportClosure(workspace: Workspace, tests: readonly TextFile[]): Source[] {
  const found: Source[] = []
  const seen = new Set<string>()
  const queue = tests.map((file) => file.path)
  for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
    if (seen.has(path)) continue
    seen.add(path)
    const source = workspace.source(path)
    if (source === undefined) continue
    found.push(source)
    for (const declaration of source.imports) {
      const targets =
        declaration.specifiers.length === 0
          ? [relativeFile(workspace, path, declaration.source.value)]
          : declaration.specifiers.map((specifier) => {
              const origin = workspace.bindings.origin(path, specifier.local.start)
              return origin.kind === 'source' ? origin.file : undefined
            })
      for (const target of targets) {
        if (target !== undefined && !isProduction(target) && !seen.has(target)) queue.push(target)
      }
    }
  }
  return found
}

function spiedModule(
  workspace: Workspace,
  source: Source,
  node: ESTree.Expression,
  packages: readonly string[],
  depth = 0,
): string | undefined {
  const value = unwrap(node)
  if (depth > 8) return undefined
  if (value.type === 'ImportExpression') {
    const specifier = specifierOf(workspace, source, value.source)
    return specifier !== undefined && isOwnSpecifier(specifier, packages) ? specifier : undefined
  }
  const root = chainRoot(value)
  if (root === undefined) return undefined
  const origin = workspace.origin(source, root)
  if (origin.kind !== 'source') return undefined
  if (origin.file !== source.path) return origin.file
  const held = workspace.initializer(origin)
  if (held === undefined) return undefined
  const init = unwrap(held.init)
  if (
    init.type !== 'Identifier' &&
    init.type !== 'MemberExpression' &&
    init.type !== 'ImportExpression'
  ) {
    return undefined
  }
  return spiedModule(workspace, held.source, init, packages, depth + 1)
}

export function checkOwnMocks(input: OwnMocksInput): Violation[] {
  const workspace = workspaceOf(input)
  const violations: Violation[] = []
  for (const source of supportClosure(workspace, input.tests)) {
    for (const call of source.calls) {
      const callee = unwrap(call.callee)
      if (callee.type !== 'MemberExpression') continue
      if (!workspace.isFramework(source, callee.object, VI)) continue
      const method = memberName(callee)
      const line = lineAt(source.text, call.start)
      const shown = source.text.slice(callee.start, callee.end)
      if (method !== undefined && MOCKS.has(method)) {
        const specifier = specifierOf(workspace, source, call.arguments[0])
        if (specifier === undefined || !isOwnSpecifier(specifier, input.packages)) continue
        violations.push({
          rule: 'test-bar/own-mock',
          file: source.path,
          message: `line ${line}: ${shown}('${specifier}') replaces a module of this repository: mock only what you don't own, and run your own code for real`,
        })
        continue
      }
      if (method !== 'spyOn') continue
      const target = argument(call.arguments[0])
      if (target === undefined) continue
      const module = spiedModule(workspace, source, target, input.packages)
      if (module === undefined) continue
      const held = source.text.slice(target.start, target.end)
      violations.push({
        rule: 'test-bar/own-mock',
        file: source.path,
        message: `line ${line}: ${shown}(${held}, …) replaces what ${module}, a module of this repository, holds: mock only what you don't own, and run your own code for real`,
      })
    }
  }
  return violations
}

const FRAMEWORK_SPECIFIER =
  /^(?:vitest|vite-plus\/test|@vitest\/[^/]+|@playwright\/test|playwright)(?:\/|$)/

export function checkUnresolvedImports(input: OwnMocksInput): Violation[] {
  const workspace = workspaceOf(input)
  const violations: Violation[] = []
  for (const source of supportClosure(workspace, input.tests)) {
    for (const declaration of source.imports) {
      const specifier = declaration.source.value
      const framework = FRAMEWORK_SPECIFIER.test(specifier)
      const own =
        isOwnSpecifier(specifier, input.packages) &&
        !specifier.startsWith('#') &&
        (!/\.[a-z]+$/.test(specifier) || SOURCE_EXTENSION.test(specifier))
      if (!framework && !own) continue
      for (const specifierNode of declaration.specifiers) {
        const origin = workspace.bindings.origin(source.path, specifierNode.local.start)
        if (origin.kind !== 'global') continue
        violations.push({
          rule: 'test-bar/unresolved-import',
          file: source.path,
          message: `line ${lineAt(source.text, specifierNode.start)}: ${specifierNode.local.name} of '${specifier}' resolves to nothing the TypeScript checker knows, so the test bar would read it as a global: fix the import, or the resolver`,
        })
      }
    }
  }
  return violations
}
