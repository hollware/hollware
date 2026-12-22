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

function definedOperations(release: readonly TextFile[]): {
  defined: Map<string, { name: unknown; scopes: unknown }>
  list: ESTree.Expression | undefined
} {
  const defined = new Map<string, { name: unknown; scopes: unknown }>()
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
  return { defined, list }
}

export function releaseOperations(release: readonly TextFile[]): {
  operations: Record<string, unknown>
  problems: string[]
} {
  const { defined, list } = definedOperations(release)
  const problems: string[] = []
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

export type ReleaseGate = 'public' | 'operation' | 'admin' | readonly string[]

const WHOLE_SITE_FILE = 'packages/server/src/http/whole-site.ts'
const LOCAL_CALL = /(?<![.\w$])([A-Za-z_$][\w$]*)\s*(?:<[^<>()]*>)?\s*\(/g
const LISTED_SCOPES = /(?<![.\w$])missingScopes\(\s*principal,\s*(\[[^\]]*\])\s*\)/g
const SPEC_SCOPES = /(?<![.\w$])missingScopes\(\s*principal,\s*([A-Za-z_$][\w$]*)\.scopes\s*\)/g
const WHOLE_SITE_CALL = /(?<![.\w$])refusedWholeSite\(/
const QUOTED = /'([^'\\]*)'/g
const PROTECTS = /(?<![\w$])protect\w*\(/

function quoted(text: string): string[] {
  return [...text.matchAll(QUOTED)].map((match) => match[1] ?? '')
}

function wholeSiteScopes(release: readonly TextFile[]): readonly string[] | string {
  const file = release.find((entry) => entry.path === WHOLE_SITE_FILE)
  const body =
    file === undefined ? undefined : declarationsOf(file).functions.get('refusedWholeSite')
  const checked =
    body === undefined
      ? null
      : /^.*?if \(!principal\.scopes\.includes\('([^']+)'\)\) \{ return insufficientScope\(\['([^']+)'\]/.exec(
          body,
        )
  if (checked === null || checked[1] !== checked[2]) {
    return `${WHOLE_SITE_FILE} of the release declares no refusedWholeSite whose first check refuses a principal without one scope`
  }
  return [checked[1] ?? '']
}

function coreImports(program: ESTree.Program): Map<string, string> {
  const imported = new Map<string, string>()
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || statement.source.value !== '@hollware/core') {
      continue
    }
    for (const specifier of statement.specifiers) {
      if (specifier.type !== 'ImportSpecifier') continue
      const name =
        specifier.imported.type === 'Identifier'
          ? specifier.imported.name
          : String(specifier.imported.value)
      imported.set(specifier.local.name, name)
    }
  }
  return imported
}

export function releaseRoutes(release: readonly TextFile[]): {
  routes: string[]
  gates: Map<string, ReleaseGate>
  problems: string[]
} {
  const routes: string[] = []
  const gates = new Map<string, ReleaseGate>()
  const problems: string[] = []
  const { defined } = definedOperations(release)
  const wholeSite = wholeSiteScopes(release)
  for (const file of release) {
    if (!file.path.startsWith('packages/server/src/')) continue
    const program = parseSync(file.path, file.text).program
    const { values } = declarationsOf(file)
    const imports = coreImports(program)
    const strings = (name: string): string[] | undefined => {
      const init = values.get(name)
      const value = init === undefined ? NOT_LITERAL : literalOf(init)
      if (!value.ok) return undefined
      if (typeof value.value === 'string') return [value.value]
      return Array.isArray(value.value) && value.value.every((item) => typeof item === 'string')
        ? value.value
        : undefined
    }
    const textOf = (node: { start: number; end: number }): string =>
      file.text.slice(node.start, node.end).replace(/\s+/g, ' ')
    const locals = new Map<string, string[]>()
    const local = (name: string, text: string): void => {
      locals.set(name, [...(locals.get(name) ?? []), text])
    }
    const loops = new Map<string, string[] | undefined>()
    const returnsNext: { start: number; end: number; test: string }[] = []
    new Visitor({
      ForOfStatement(node) {
        const left = node.left
        if (left.type !== 'VariableDeclaration') return
        const [declarator] = left.declarations
        if (declarator?.id.type !== 'Identifier') return
        const right = unwrap(node.right)
        loops.set(declarator.id.name, right.type === 'Identifier' ? strings(right.name) : undefined)
      },
      VariableDeclarator(node) {
        if (node.id.type === 'Identifier' && node.init !== null)
          local(node.id.name, textOf(node.init))
      },
      FunctionDeclaration(node) {
        if (node.id !== null) local(node.id.name, textOf(node))
      },
      IfStatement(node) {
        const consequent = node.consequent
        if (
          consequent.type === 'ReturnStatement' &&
          consequent.argument !== null &&
          /^next\(\)$/.test(textOf(consequent.argument))
        ) {
          returnsNext.push({ start: node.start, end: node.end, test: textOf(node.test) })
        }
      },
    }).visit(program)
    const expanded = (text: string): string => {
      const seen = new Set<string>()
      const parts = [text]
      for (let at = 0; at < parts.length; at += 1) {
        for (const match of (parts[at] ?? '').matchAll(LOCAL_CALL)) {
          const name = match[1] ?? ''
          if (seen.has(name)) continue
          seen.add(name)
          parts.push(...(locals.get(name) ?? []))
        }
      }
      return parts.join('\n')
    }
    const derive = (text: string, where: string): ReleaseGate[] => {
      const found: ReleaseGate[] = []
      if (/principal\.kind !== 'oauth'/.test(text)) found.push('admin')
      if (/(?<![\w$])OPERATIONS\.find\(/.test(text) && /(?<![.\w$])cross\(/.test(text)) {
        found.push('operation')
      }
      for (const match of text.matchAll(LISTED_SCOPES)) found.push(quoted(match[1] ?? ''))
      for (const match of text.matchAll(SPEC_SCOPES)) {
        const spec = defined.get(imports.get(match[1] ?? '') ?? '')
        const scopes = spec?.scopes
        if (Array.isArray(scopes) && scopes.every((scope) => typeof scope === 'string')) {
          found.push(scopes)
        } else {
          problems.push(
            `${where}: ${match[1]}.scopes names no operation of @hollware/core defined by defineOperation with literal scopes`,
          )
        }
      }
      if (WHOLE_SITE_CALL.test(text)) {
        if (typeof wholeSite === 'string') problems.push(wholeSite)
        else found.push(wholeSite)
      }
      return found
    }
    const middlewares: {
      start: number
      gates: ReleaseGate[]
      exact: string[]
      prefixes: string[]
    }[] = []
    new Visitor({
      CallExpression(node) {
        const callee = node.callee
        if (callee.type !== 'MemberExpression' || callee.computed) return
        if (callee.object.type !== 'Identifier' || callee.object.name !== 'app') return
        if (callee.property.type !== 'Identifier' || callee.property.name !== 'use') return
        const [first, handler] = node.arguments
        if (first === undefined || first.type === 'SpreadElement') return
        const path = literalOf(first)
        if (!path.ok || typeof path.value !== 'string' || !isTokenPath(path.value)) return
        if (handler === undefined) return
        const where = `${file.path}: app.use at offset ${node.start}`
        const tests = returnsNext.filter(
          (statement) => statement.start >= handler.start && statement.end <= handler.end,
        )
        const exact: string[] = []
        const prefixes: string[] = []
        for (const { test } of tests) {
          for (const match of test.matchAll(/startsWith\('([^']*)'\)/g))
            prefixes.push(match[1] ?? '')
          for (const match of test.matchAll(/=== '([^']*)'/g)) exact.push(match[1] ?? '')
          for (const match of test.matchAll(/([A-Za-z_$][\w$]*)\.has\(/g)) {
            exact.push(...(strings(match[1] ?? '') ?? []))
          }
        }
        middlewares.push({
          start: node.start,
          gates: derive(expanded(textOf(handler)), where),
          exact,
          prefixes,
        })
      },
    }).visit(program)
    new Visitor({
      CallExpression(node) {
        const callee = node.callee
        if (callee.type !== 'MemberExpression' || callee.computed) return
        if (callee.object.type !== 'Identifier' || callee.object.name !== 'app') return
        if (callee.property.type !== 'Identifier' || !VERBS.has(callee.property.name)) return
        const method = callee.property.name.toUpperCase()
        const [first, ...handlers] = node.arguments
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
        const last = handlers.at(-1)
        const text =
          handlers[0] === undefined || last === undefined
            ? ''
            : expanded(textOf({ start: handlers[0].start, end: last.end }))
        for (const path of paths) {
          if (!isTokenPath(path)) continue
          const route = `${method} ${path}`
          routes.push(route)
          const found = derive(text, `${file.path}: route ${route}`)
          let skipped = false
          for (const middleware of middlewares) {
            if (middleware.start > node.start) continue
            if (
              middleware.exact.includes(path) ||
              middleware.prefixes.some((prefix) => path.startsWith(prefix))
            ) {
              skipped = true
            } else {
              found.push(...middleware.gates)
            }
          }
          if (skipped && found.length === 0 && !PROTECTS.test(text)) found.push('public')
          const distinct = [...new Set(found.map((gate) => JSON.stringify(gate)))]
          if (distinct.length > 1) {
            problems.push(
              `${file.path}: route ${route} derives several gates: ${distinct.join(', ')}`,
            )
          } else if (found[0] !== undefined) {
            gates.set(route, found[0])
          }
        }
      },
    }).visit(program)
  }
  return { routes: routes.sort(), gates, problems: [...new Set(problems)] }
}

type CopiedGate = 'protocol' | ReleaseGate

function isGate(value: unknown): value is CopiedGate {
  return (
    value === 'protocol' ||
    value === 'operation' ||
    value === 'admin' ||
    (Array.isArray(value) && value.every((scope) => typeof scope === 'string'))
  )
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

function gatedList(value: unknown, length: number): [string, CopiedGate, unknown][] | undefined {
  if (!Array.isArray(value)) return undefined
  const rows: [string, CopiedGate, unknown][] = []
  for (const row of value) {
    if (
      !Array.isArray(row) ||
      row.length !== length ||
      typeof row[0] !== 'string' ||
      typeof row[1] !== 'string' ||
      !isGate(row[2])
    ) {
      return undefined
    }
    rows.push([`${row[0]} ${row[1]}`, row[2], row[3]])
  }
  return rows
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

  const { routes, gates, problems: routeProblems } = releaseRoutes(input.release)
  for (const problem of routeProblems) report('release', problem)
  const tokenLiteral = pinnedLiteral('TOKEN_ROUTES_2_4_1')
  const publicLiteral = pinnedLiteral('PUBLIC_ROUTES_2_4_1')
  const probedLiteral = pinnedLiteral('PROBED_2_4_1')
  const tokenRoutes = tokenLiteral.ok ? gatedList(tokenLiteral.value, 3) : undefined
  const publicRoutes = publicLiteral.ok ? routeList(publicLiteral.value) : undefined
  const probed = probedLiteral.ok ? gatedList(probedLiteral.value, 4) : undefined
  if (tokenRoutes === undefined || publicRoutes === undefined || probed === undefined) {
    report(
      'copy',
      'the copy declares no literal TOKEN_ROUTES_2_4_1 of [method, path, gate], PUBLIC_ROUTES_2_4_1 of [method, path] and PROBED_2_4_1 of [method, path, gate, probe]',
    )
    return violations
  }
  const copied = [...tokenRoutes.map(([route]) => route), ...publicRoutes]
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

  const shown = (gate: CopiedGate | undefined): string => JSON.stringify(gate)
  const probes = new Map(probed.map(([route, gate, probe]) => [route, { gate, probe }]))
  for (const [route, gate] of [
    ...tokenRoutes,
    ...publicRoutes.map((route) => [route, 'public'] as const),
  ]) {
    if (!routes.includes(route)) continue
    const derived = gates.get(route)
    const probe = probes.get(route)
    if (derived !== undefined) {
      if (shown(derived) !== shown(gate)) {
        report(
          'drift',
          `route ${route} has the gate ${shown(derived)} in the release, not ${shown(gate)}`,
        )
      }
      if (probe !== undefined) {
        report(
          'probed',
          `route ${route} is probed, but the release derives its gate ${shown(derived)}`,
        )
      }
    } else if (probe === undefined) {
      report(
        'underived',
        `the gate ${shown(gate)} of route ${route} is not one this guard derives from the release: probe a Worker of the release and record the statuses in PROBED_2_4_1`,
      )
    } else if (shown(probe.gate) !== shown(gate)) {
      report('probed', `route ${route} is probed as ${shown(probe.gate)}, not ${shown(gate)}`)
    }
  }
  for (const [route, { gate, probe }] of probes) {
    if (!tokenRoutes.some(([listed]) => listed === route)) {
      report('probed', `route ${route} is probed, but it is not one of TOKEN_ROUTES_2_4_1`)
    }
    const statuses = Object.entries(Object(probe))
    if (statuses.length === 0 || statuses.some(([, status]) => typeof status !== 'number')) {
      report('probed', `the probe of route ${route} records no status of each request`)
    } else if (
      gate === 'protocol' &&
      (Reflect.get(Object(probe), 'initialize') !== 200 ||
        Reflect.get(Object(probe), 'tools/call') !== 403)
    ) {
      report(
        'probed',
        `the probe of route ${route} does not show the gate "protocol": initialize answered 200 and tools/call 403`,
      )
    }
  }
  return violations
}
