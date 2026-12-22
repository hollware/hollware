import type { ESTree } from 'vite-plus'
import { parseSync, Visitor } from 'vite-plus'
import type { TextFile, Violation } from './types.ts'

export interface PinnedReleaseInput {
  release: readonly TextFile[]
  pinned: TextFile
}

const SCOPES_FILE = 'packages/core/src/scopes.ts'
const ROLES_FILE = 'packages/server/src/auth/roles.ts'
const TOKEN_FILE = 'packages/server/src/auth/token.ts'
const SPECS_FILE = 'packages/core/src/operations/specs.ts'

const LITERALS: readonly (readonly [string, string])[] = [
  ['SCOPES', SCOPES_FILE],
  ['IMPLIED', SCOPES_FILE],
  ['ROLES', ROLES_FILE],
  ['LOOKUP', TOKEN_FILE],
]

const FUNCTIONS: readonly (readonly [string, string])[] = [
  ['isScope', SCOPES_FILE],
  ['withImplied', SCOPES_FILE],
  ['isRole', ROLES_FILE],
  ['effectiveScopes', ROLES_FILE],
  ['parseTokenScopes', TOKEN_FILE],
]

const VERBS: ReadonlySet<string> = new Set(['get', 'post', 'put', 'delete', 'patch', 'all'])

type Literal = { ok: true; value: unknown } | { ok: false }

const NOT_LITERAL: Literal = { ok: false }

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

function keyOf(property: ESTree.ObjectPropertyKind): string | undefined {
  if (property.type !== 'Property') return undefined
  if (!property.computed && property.key.type === 'Identifier') return property.key.name
  return property.key.type === 'Literal' && typeof property.key.value === 'string'
    ? property.key.value
    : undefined
}

function literalOf(node: ESTree.Expression): Literal {
  const expression = unwrap(node)
  switch (expression.type) {
    case 'Literal':
      return typeof expression.value === 'string' || typeof expression.value === 'number'
        ? { ok: true, value: expression.value }
        : NOT_LITERAL
    case 'TemplateLiteral':
      return expression.expressions.length === 0
        ? { ok: true, value: expression.quasis[0]?.value.cooked ?? '' }
        : NOT_LITERAL
    case 'NewExpression':
      return expression.callee.type === 'Identifier' &&
        expression.callee.name === 'Set' &&
        expression.arguments.length === 1 &&
        expression.arguments[0]?.type !== 'SpreadElement' &&
        expression.arguments[0] !== undefined
        ? literalOf(expression.arguments[0])
        : NOT_LITERAL
    case 'ArrayExpression': {
      const values: unknown[] = []
      for (const element of expression.elements) {
        if (element === null || element.type === 'SpreadElement') return NOT_LITERAL
        const item = literalOf(element)
        if (!item.ok) return NOT_LITERAL
        values.push(item.value)
      }
      return { ok: true, value: values }
    }
    case 'ObjectExpression': {
      const record: Record<string, unknown> = {}
      for (const property of expression.properties) {
        const key = keyOf(property)
        if (key === undefined || property.type !== 'Property') return NOT_LITERAL
        if (
          property.value.type === 'CallExpression' &&
          property.value.callee.type === 'Identifier' &&
          property.value.callee.name === 'withImplied' &&
          property.value.arguments.length === 1 &&
          property.value.arguments[0]?.type !== 'SpreadElement' &&
          property.value.arguments[0] !== undefined
        ) {
          const base = literalOf(property.value.arguments[0])
          if (!base.ok) return NOT_LITERAL
          record[key] = { withImplied: base.value }
          continue
        }
        const item = literalOf(property.value)
        if (!item.ok) return NOT_LITERAL
        record[key] = item.value
      }
      return { ok: true, value: record }
    }
    default:
      return NOT_LITERAL
  }
}

interface Declarations {
  values: Map<string, ESTree.Expression>
  functions: Map<string, string>
}

function declarationsOf(file: TextFile): Declarations {
  const values = new Map<string, ESTree.Expression>()
  const functions = new Map<string, string>()
  for (const statement of parseSync(file.path, file.text).program.body) {
    const declaration =
      statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    if (declaration === null || declaration === undefined) continue
    if (declaration.type === 'FunctionDeclaration' && declaration.id !== null) {
      functions.set(
        declaration.id.name,
        file.text.slice(declaration.start, declaration.end).replace(/\s+/g, ' '),
      )
    }
    if (declaration.type === 'VariableDeclaration') {
      for (const declarator of declaration.declarations) {
        if (declarator.id.type === 'Identifier' && declarator.init !== null) {
          values.set(declarator.id.name, declarator.init)
        }
      }
    }
  }
  return { values, functions }
}

function defineOperationOf(node: ESTree.Expression): { name: unknown; scopes: unknown } | null {
  const call = unwrap(node)
  if (call.type !== 'CallExpression') return null
  if (call.callee.type !== 'Identifier' || call.callee.name !== 'defineOperation') return null
  const [argument] = call.arguments
  if (argument === undefined || argument.type === 'SpreadElement') return null
  const object = unwrap(argument)
  if (object.type !== 'ObjectExpression') return null
  const field = (name: string): unknown => {
    for (const property of object.properties) {
      if (keyOf(property) === name && property.type === 'Property') {
        const value = literalOf(property.value)
        return value.ok ? value.value : undefined
      }
    }
    return undefined
  }
  return { name: field('name'), scopes: field('scopes') }
}

export function releaseOperations(release: readonly TextFile[]): {
  operations: Record<string, unknown>
  problems: string[]
} {
  const defined = new Map<string, { name: unknown; scopes: unknown }>()
  const problems: string[] = []
  let list: ESTree.Expression | undefined
  for (const file of release) {
    if (!file.path.startsWith('packages/core/src/')) continue
    const { values } = declarationsOf(file)
    for (const [identifier, init] of values) {
      const operation = defineOperationOf(init)
      if (operation !== null) defined.set(identifier, operation)
    }
    if (file.path === SPECS_FILE) list = values.get('OPERATIONS')
  }
  const operations: Record<string, unknown> = {}
  const array = list === undefined ? undefined : unwrap(list)
  if (array?.type !== 'ArrayExpression') {
    return { operations, problems: [`${SPECS_FILE} declares no array OPERATIONS`] }
  }
  for (const element of array.elements) {
    const operation =
      element !== null && element.type === 'Identifier' ? defined.get(element.name) : undefined
    if (operation === undefined || typeof operation.name !== 'string') {
      problems.push(
        `an element of OPERATIONS at offset ${element?.start ?? array.start} is no operation defined by defineOperation with a literal name`,
      )
      continue
    }
    operations[operation.name] = operation.scopes
  }
  return { operations, problems }
}

function isTokenPath(path: string): boolean {
  return path === '/mcp' || path.startsWith('/mcp/') || path === '/v1' || path.startsWith('/v1/')
}

export function releaseRoutes(release: readonly TextFile[]): {
  routes: string[]
  problems: string[]
} {
  const routes: string[] = []
  const problems: string[] = []
  for (const file of release) {
    if (!file.path.startsWith('packages/server/src/')) continue
    const program = parseSync(file.path, file.text).program
    const { values } = declarationsOf(file)
    const strings = (name: string): string[] | undefined => {
      const init = values.get(name)
      const value = init === undefined ? NOT_LITERAL : literalOf(init)
      if (!value.ok) return undefined
      if (typeof value.value === 'string') return [value.value]
      return Array.isArray(value.value) && value.value.every((item) => typeof item === 'string')
        ? value.value
        : undefined
    }
    const loops = new Map<string, string[] | undefined>()
    new Visitor({
      ForOfStatement(node) {
        const left = node.left
        if (left.type !== 'VariableDeclaration') return
        const [declarator] = left.declarations
        if (declarator?.id.type !== 'Identifier') return
        const right = unwrap(node.right)
        loops.set(declarator.id.name, right.type === 'Identifier' ? strings(right.name) : undefined)
      },
    }).visit(program)
    new Visitor({
      CallExpression(node) {
        const callee = node.callee
        if (callee.type !== 'MemberExpression' || callee.computed) return
        if (callee.object.type !== 'Identifier' || callee.object.name !== 'app') return
        if (callee.property.type !== 'Identifier' || !VERBS.has(callee.property.name)) return
        const method = callee.property.name.toUpperCase()
        const [first] = node.arguments
        if (first === undefined || first.type === 'SpreadElement') return
        const argument = unwrap(first)
        const literal = literalOf(argument)
        const paths =
          literal.ok && typeof literal.value === 'string'
            ? [literal.value]
            : argument.type === 'Identifier'
              ? (strings(argument.name) ?? loops.get(argument.name))
              : argument.type === 'TemplateLiteral' &&
                  !isTokenPath(argument.quasis[0]?.value.cooked ?? '')
                ? []
                : undefined
        if (paths === undefined) {
          problems.push(
            `${file.path}: the path of app.${callee.property.name} at offset ${argument.start} is not a string this guard can read`,
          )
          return
        }
        for (const path of paths) if (isTokenPath(path)) routes.push(`${method} ${path}`)
      },
    }).visit(program)
  }
  return { routes: routes.sort(), problems }
}

function routeList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const routes: string[] = []
  for (const route of value) {
    if (!Array.isArray(route) || typeof route[0] !== 'string' || typeof route[1] !== 'string') {
      return undefined
    }
    routes.push(`${route[0]} ${route[1]}`)
  }
  return routes
}

export function checkPinnedRelease(input: PinnedReleaseInput): Violation[] {
  const violations: Violation[] = []
  const report = (rule: string, message: string): void => {
    violations.push({ rule: `pinned-release/${rule}`, file: input.pinned.path, message })
  }
  const pinned = declarationsOf(input.pinned)
  const released = new Map(input.release.map((file) => [file.path, declarationsOf(file)]))
  const pinnedLiteral = (name: string): Literal => {
    const init = pinned.values.get(name)
    return init === undefined ? NOT_LITERAL : literalOf(init)
  }

  for (const [name, path] of [...LITERALS, ['ROLE_SCOPES', ROLES_FILE] as const]) {
    const init = released.get(path)?.values.get(name)
    const release = init === undefined ? NOT_LITERAL : literalOf(init)
    const copy = pinnedLiteral(name)
    if (!release.ok) {
      report('release', `${path} of the release declares no literal ${name}`)
    } else if (!copy.ok) {
      report('copy', `the copy declares no literal ${name}`)
    } else if (JSON.stringify(copy.value) !== JSON.stringify(release.value)) {
      report('drift', `${name} differs from ${path} of the release`)
    }
  }

  for (const [name, path] of FUNCTIONS) {
    const release = released.get(path)?.functions.get(name)
    const copy = pinned.functions.get(name)
    if (release === undefined) {
      report('release', `${path} of the release declares no function ${name}`)
    } else if (copy === undefined) {
      report('copy', `the copy declares no function ${name}`)
    } else if (copy !== release) {
      report('drift', `function ${name} differs from ${path} of the release`)
    }
  }

  const { operations, problems: operationProblems } = releaseOperations(input.release)
  for (const problem of operationProblems) report('release', problem)
  const copiedOperations = pinnedLiteral('OPERATIONS_2_4_1')
  if (!copiedOperations.ok) {
    report('copy', 'the copy declares no literal OPERATIONS_2_4_1')
  } else {
    const copy = Object(copiedOperations.value)
    for (const name of new Set([...Object.keys(operations), ...Object.keys(copy)])) {
      const want = JSON.stringify(operations[name])
      const have = JSON.stringify(Reflect.get(copy, name))
      if (!(name in operations)) report('drift', `operation ${name} is not one of the release`)
      else if (!(name in copy)) report('drift', `operation ${name} of the release is missing`)
      else if (want !== have)
        report('drift', `operation ${name} needs ${want} in the release, not ${have}`)
    }
  }

  const { routes, problems: routeProblems } = releaseRoutes(input.release)
  for (const problem of routeProblems) report('release', problem)
  const routesOf = (name: string): string[] | undefined => {
    const literal = pinnedLiteral(name)
    return literal.ok ? routeList(literal.value) : undefined
  }
  const tokenRoutes = routesOf('TOKEN_ROUTES_2_4_1')
  const publicRoutes = routesOf('PUBLIC_ROUTES_2_4_1')
  if (tokenRoutes === undefined || publicRoutes === undefined) {
    report('copy', 'the copy declares no literal TOKEN_ROUTES_2_4_1 and PUBLIC_ROUTES_2_4_1')
    return violations
  }
  const copied = [...tokenRoutes, ...publicRoutes]
  for (const route of new Set(copied)) {
    if (copied.filter((other) => other === route).length > 1) {
      report('copy', `route ${route} is listed more than once`)
    }
  }
  for (const route of new Set(routes)) {
    if (!copied.includes(route)) report('drift', `route ${route} of the release is missing`)
  }
  for (const route of new Set(copied)) {
    if (!routes.includes(route)) report('drift', `route ${route} is not one of the release`)
  }
  return violations
}
