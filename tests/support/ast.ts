import type { ESTree } from 'vite-plus'
import { parseSync, Visitor } from 'vite-plus'

function moduleExportName(node: ESTree.ModuleExportName): string {
  return node.type === 'Literal' ? node.value : node.name
}

export function exportedNames(path: string, text: string): string[] {
  const names: string[] = []
  new Visitor({
    ExportNamedDeclaration(node) {
      if (node.exportKind === 'type') return
      const { declaration } = node
      if (declaration?.type === 'FunctionDeclaration' && declaration.id !== null) {
        names.push(declaration.id.name)
      } else if (declaration?.type === 'VariableDeclaration') {
        for (const declarator of declaration.declarations) {
          if (declarator.id.type === 'Identifier') names.push(declarator.id.name)
        }
      }
      for (const specifier of node.specifiers) {
        if (specifier.exportKind !== 'type') names.push(moduleExportName(specifier.exported))
      }
    },
  }).visit(parseSync(path, text).program)
  return names
}

export interface ImportBinding {
  specifier: string
  imported: string
  local: string
}

export function importBindings(path: string, text: string): ImportBinding[] {
  const bindings: ImportBinding[] = []
  new Visitor({
    ImportDeclaration(node) {
      if (node.importKind === 'type') return
      const specifier = node.source.value
      for (const item of node.specifiers) {
        if (item.type === 'ImportSpecifier') {
          if (item.importKind === 'type') continue
          bindings.push({
            specifier,
            imported: moduleExportName(item.imported),
            local: item.local.name,
          })
        } else if (item.type === 'ImportDefaultSpecifier') {
          bindings.push({ specifier, imported: 'default', local: item.local.name })
        } else {
          bindings.push({ specifier, imported: '*', local: item.local.name })
        }
      }
    },
  }).visit(parseSync(path, text).program)
  return bindings
}

function unwrap(node: ESTree.Expression): ESTree.Expression {
  switch (node.type) {
    case 'ParenthesizedExpression':
    case 'TSNonNullExpression':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
      return unwrap(node.expression)
    default:
      return node
  }
}

function calleeName(callee: ESTree.Expression): string | undefined {
  const node = unwrap(callee)
  if (node.type === 'Identifier') return node.name
  if (node.type !== 'MemberExpression') return undefined
  const object = unwrap(node.object)
  if (object.type !== 'Identifier') return undefined
  if (!node.computed) {
    return node.property.type === 'Identifier' ? `${object.name}.${node.property.name}` : undefined
  }
  const { property } = node
  return property.type === 'Literal' && typeof property.value === 'string'
    ? `${object.name}.${property.value}`
    : undefined
}

interface Span {
  start: number
  end: number
}

interface Definition {
  name: string
  scope: Span
  body: Span
}

export interface CallIndex {
  directCalls: (start: number, end: number) => Set<string>
  reachableCalls: (start: number, end: number) => Set<string>
}

export function indexCalls(path: string, text: string): CallIndex {
  const calls: { name: string; start: number }[] = []
  const definitions: Definition[] = []
  const scopes: Span[] = [{ start: 0, end: text.length }]
  const scope = (): Span => scopes[scopes.length - 1] ?? { start: 0, end: text.length }
  const enter = (node: Span): void => {
    scopes.push({ start: node.start, end: node.end })
  }
  const leave = (): void => {
    scopes.pop()
  }

  new Visitor({
    CallExpression(node) {
      const name = calleeName(node.callee)
      if (name !== undefined) calls.push({ name, start: node.start })
    },
    FunctionDeclaration(node) {
      if (node.id !== null) {
        definitions.push({
          name: node.id.name,
          scope: scope(),
          body: { start: node.start, end: node.end },
        })
      }
      enter(node)
    },
    'FunctionDeclaration:exit': leave,
    FunctionExpression: enter,
    'FunctionExpression:exit': leave,
    ArrowFunctionExpression: enter,
    'ArrowFunctionExpression:exit': leave,
    VariableDeclarator(node) {
      if (node.id.type !== 'Identifier' || node.init === null) return
      const init = unwrap(node.init)
      if (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression') {
        definitions.push({
          name: node.id.name,
          scope: scope(),
          body: { start: init.start, end: init.end },
        })
      }
    },
  }).visit(parseSync(path, text).program)

  const resolve = (name: string, offset: number): Definition | undefined => {
    let best: Definition | undefined
    for (const definition of definitions) {
      const { scope: around } = definition
      if (definition.name !== name || offset < around.start || offset >= around.end) continue
      if (best === undefined || around.end - around.start < best.scope.end - best.scope.start) {
        best = definition
      }
    }
    return best
  }

  const directCalls = (start: number, end: number): Set<string> =>
    new Set(calls.filter((call) => call.start >= start && call.start < end).map((c) => c.name))

  const reachableCalls = (start: number, end: number): Set<string> => {
    const found = new Set<string>()
    const followed = new Set<Definition>()
    const walk = (from: number, to: number): void => {
      for (const call of calls) {
        if (call.start < from || call.start >= to) continue
        found.add(call.name)
        const definition = resolve(call.name, call.start)
        if (definition !== undefined && !followed.has(definition)) {
          followed.add(definition)
          walk(definition.body.start, definition.body.end)
        }
      }
    }
    walk(start, end)
    return found
  }

  return { directCalls, reachableCalls }
}

export function chainRoot(node: ESTree.Expression): ESTree.IdentifierReference | undefined {
  switch (node.type) {
    case 'Identifier':
      return node
    case 'MemberExpression':
      return chainRoot(node.object)
    case 'CallExpression':
      return chainRoot(node.callee)
    case 'TaggedTemplateExpression':
      return chainRoot(node.tag)
    case 'ChainExpression':
    case 'ParenthesizedExpression':
    case 'TSNonNullExpression':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
      return chainRoot(node.expression)
    default:
      return undefined
  }
}

export function memberName(node: ESTree.MemberExpression): string | undefined {
  if (!node.computed) return node.property.type === 'Identifier' ? node.property.name : undefined
  const { property } = node
  return property.type === 'Literal' && typeof property.value === 'string'
    ? property.value
    : undefined
}

export function testFunctionNames(
  path: string,
  text: string,
  program: ESTree.Program,
  base: ReadonlySet<string>,
): Set<string> {
  const names = new Set(base)
  for (const binding of importBindings(path, text)) {
    if (base.has(binding.imported)) names.add(binding.local)
  }
  const derived: { name: string; from: ESTree.Expression }[] = []
  new Visitor({
    VariableDeclarator(node) {
      if (node.id.type === 'Identifier' && node.init !== null) {
        derived.push({ name: node.id.name, from: node.init })
      }
    },
  }).visit(program)
  for (let grew = true; grew;) {
    grew = false
    for (const { name, from } of derived) {
      const root = chainRoot(from)
      if (!names.has(name) && root !== undefined && names.has(root.name)) {
        names.add(name)
        grew = true
      }
    }
  }
  return names
}

export function patternIdentifiers(node: ESTree.Node | null | undefined): ESTree.Node[] {
  if (node === null || node === undefined) return []
  switch (node.type) {
    case 'Identifier':
      return [node]
    case 'ObjectPattern':
      return node.properties.flatMap((property) =>
        patternIdentifiers(property.type === 'RestElement' ? property.argument : property.value),
      )
    case 'ArrayPattern':
      return node.elements.flatMap((element) => patternIdentifiers(element))
    case 'RestElement':
      return patternIdentifiers(node.argument)
    case 'AssignmentPattern':
      return patternIdentifiers(node.left)
    case 'TSParameterProperty':
      return patternIdentifiers(node.parameter)
    default:
      return []
  }
}

export interface Reference {
  name: string
  start: number
  end: number
}

export interface IdentifierRoles {
  references: Reference[]
  declared: Set<number>
  shorthands: Set<number>
}

export function identifierRoles(program: ESTree.Program): IdentifierRoles {
  const seen: Reference[] = []
  const declared = new Set<number>()
  const shorthands = new Set<number>()
  const names = new Set<ESTree.Node>()
  const declare = (node: ESTree.Node | null | undefined): void => {
    for (const identifier of patternIdentifiers(node)) declared.add(identifier.start)
  }
  const declareParams = (node: ESTree.Function | ESTree.ArrowFunctionExpression): void => {
    for (const param of node.params) declare(param)
  }
  const name = (node: ESTree.Node, computed: boolean): void => {
    if (!computed) names.add(node)
  }
  new Visitor({
    Identifier(node) {
      if (!names.has(node)) seen.push(node)
    },
    MemberExpression(node) {
      name(node.property, node.computed)
    },
    Property(node) {
      name(node.key, node.computed || node.shorthand)
      if (node.shorthand) shorthands.add(node.key.start)
    },
    MethodDefinition(node) {
      name(node.key, node.computed)
    },
    PropertyDefinition(node) {
      name(node.key, node.computed)
    },
    TSPropertySignature(node) {
      name(node.key, node.computed)
    },
    ImportSpecifier(node) {
      if (node.imported !== node.local) names.add(node.imported)
      declare(node.local)
    },
    ImportDefaultSpecifier(node) {
      declare(node.local)
    },
    ImportNamespaceSpecifier(node) {
      declare(node.local)
    },
    ExportSpecifier(node) {
      if (node.exported !== node.local) names.add(node.exported)
    },
    VariableDeclarator(node) {
      declare(node.id)
    },
    FunctionDeclaration(node) {
      declare(node.id)
      declareParams(node)
    },
    FunctionExpression(node) {
      declare(node.id)
      declareParams(node)
    },
    ArrowFunctionExpression: declareParams,
    ClassDeclaration(node) {
      declare(node.id)
    },
    CatchClause(node) {
      declare(node.param)
    },
  }).visit(program)
  const starts = new Set<number>()
  const references = seen.filter((node) => {
    if (declared.has(node.start) || starts.has(node.start)) return false
    starts.add(node.start)
    return true
  })
  return { references, declared, shorthands }
}

export type LiteralResult = { ok: true; value: unknown } | { ok: false }

const NOT_LITERAL: LiteralResult = { ok: false }

interface Entry {
  key: string
  value: ESTree.Expression
}

function entryOf(property: ESTree.ObjectPropertyKind): Entry | undefined {
  if (property.type !== 'Property') return undefined
  const { key, value } = property
  if (!property.computed && key.type === 'Identifier') return { key: key.name, value }
  return key.type === 'Literal' && typeof key.value === 'string'
    ? { key: key.value, value }
    : undefined
}

function literalValue(node: ESTree.Expression, patterns: boolean): LiteralResult {
  const expression = unwrap(node)
  switch (expression.type) {
    case 'CallExpression':
      return patterns &&
        expression.callee.type === 'Identifier' &&
        expression.arguments.length === 0 &&
        expression.optional !== true
        ? { ok: true, value: { call: expression.callee.name } }
        : NOT_LITERAL
    case 'Literal': {
      const { value } = expression
      return value === null ||
        (patterns && value instanceof RegExp) ||
        ['string', 'number', 'boolean'].includes(typeof value)
        ? { ok: true, value }
        : NOT_LITERAL
    }
    case 'ArrayExpression': {
      const values: unknown[] = []
      for (const element of expression.elements) {
        if (element === null || element.type === 'SpreadElement') return NOT_LITERAL
        const item = literalValue(element, patterns)
        if (!item.ok) return NOT_LITERAL
        values.push(item.value)
      }
      return { ok: true, value: values }
    }
    case 'ObjectExpression': {
      const record: Record<string, unknown> = {}
      for (const property of expression.properties) {
        const entry = entryOf(property)
        if (entry === undefined) return NOT_LITERAL
        const item = literalValue(entry.value, patterns)
        if (!item.ok) return NOT_LITERAL
        record[entry.key] = item.value
      }
      return { ok: true, value: record }
    }
    default:
      return NOT_LITERAL
  }
}

function objectOf(node: ESTree.Expression): ESTree.ObjectExpression | undefined {
  const object = unwrap(node)
  return object.type === 'ObjectExpression' ? object : undefined
}

function configObject(argument: ESTree.Expression): ESTree.ObjectExpression | undefined {
  const node = unwrap(argument)
  if (node.type !== 'ArrowFunctionExpression') return objectOf(node)
  return node.body.type === 'BlockStatement' ? undefined : objectOf(node.body)
}

export function defaultConfigValue(
  path: string,
  text: string,
  name: string,
): ESTree.Expression | null | undefined {
  for (const statement of parseSync(path, text).program.body) {
    if (statement.type !== 'ExportDefaultDeclaration') continue
    const call = statement.declaration
    if (call.type !== 'CallExpression' || calleeName(call.callee) !== 'defineConfig') continue
    const [argument] = call.arguments
    if (argument === undefined || argument.type === 'SpreadElement') continue
    for (const property of (configObject(argument)?.properties ?? []).toReversed()) {
      const entry = entryOf(property)
      if (entry === undefined) return null
      if (entry.key === name) return entry.value
    }
  }
  return undefined
}

export function defaultConfigEntry(
  path: string,
  text: string,
  name: string,
  patterns = false,
): LiteralResult {
  const value = defaultConfigValue(path, text, name)
  return value === null || value === undefined ? NOT_LITERAL : literalValue(value, patterns)
}

export function defaultConfigSource(path: string, text: string, name: string): string | undefined {
  const value = defaultConfigValue(path, text, name)
  return value === null || value === undefined ? undefined : text.slice(value.start, value.end)
}

export function defaultConfigCalls(
  path: string,
  text: string,
  name: string,
): (string | undefined)[] | undefined {
  const value = defaultConfigValue(path, text, name)
  if (value === null || value === undefined) return undefined
  const array = unwrap(value)
  if (array.type !== 'ArrayExpression') return undefined
  return array.elements.map((element) => {
    if (element === null || element.type === 'SpreadElement') return undefined
    const call = unwrap(element)
    if (call.type !== 'CallExpression') return undefined
    const callee = calleeName(call.callee)
    return callee === undefined ? undefined : `${callee}(${call.arguments.length === 0 ? '' : '…'})`
  })
}
