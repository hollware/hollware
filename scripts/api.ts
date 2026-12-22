import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { parseSync } from 'vite-plus'

export type Surface = Readonly<Record<string, unknown>>

interface Node {
  readonly type: string
  readonly [key: string]: unknown
}

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof Reflect.get(value, 'type') === 'string'

function programOf(path: string, text: string): Node[] {
  const { program } = parseSync(path, text)
  return (program.body as unknown[]).filter(isNode)
}

function walk(node: unknown, visit: (node: Node) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (!isNode(node)) return
  visit(node)
  for (const value of Object.values(node)) {
    if (typeof value === 'object' && value !== null) walk(value, visit)
  }
}

const nameOf = (node: unknown): string | undefined => {
  if (!isNode(node)) return undefined
  const name = node['name'] ?? node['value']
  return typeof name === 'string' ? name : undefined
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted(Reflect.get(value, key))]),
  )
}

export function exportsOf(
  file: string,
  read: (path: string) => string,
  seen = new Set<string>(),
): Map<string, 'value' | 'type'> {
  const names = new Map<string, 'value' | 'type'>()
  if (seen.has(file)) return names
  seen.add(file)
  const add = (name: string, kind: 'value' | 'type') => {
    if (names.get(name) !== 'value') names.set(name, kind)
  }
  for (const node of programOf(file, read(file))) {
    if (node.type === 'ExportAllDeclaration') {
      const source = nameOf(node['source'])
      if (source === undefined || !source.startsWith('.')) continue
      const exported = nameOf(node['exported'])
      if (exported !== undefined) {
        add(exported, 'value')
        continue
      }
      for (const [name, kind] of exportsOf(resolve(dirname(file), source), read, seen)) {
        if (name !== 'default') add(name, kind)
      }
    }
    if (node.type !== 'ExportNamedDeclaration') continue
    const statementKind = node['exportKind'] === 'type' ? 'type' : 'value'
    const declaration = node['declaration']
    if (isNode(declaration)) {
      const kind = declaration.type.startsWith('TS') ? 'type' : statementKind
      if (declaration.type === 'VariableDeclaration') {
        for (const declarator of (declaration['declarations'] as unknown[]) ?? []) {
          const name = isNode(declarator) ? nameOf(declarator['id']) : undefined
          if (name !== undefined) add(name, 'value')
        }
      } else {
        const name = nameOf(declaration['id'])
        if (name !== undefined) add(name, kind === 'type' ? 'type' : 'value')
      }
    }
    for (const specifier of (node['specifiers'] as unknown[]) ?? []) {
      if (!isNode(specifier)) continue
      const name = nameOf(specifier['exported'])
      const kind = statementKind === 'type' || specifier['exportKind'] === 'type' ? 'type' : 'value'
      if (name !== undefined) add(name, kind)
    }
  }
  return names
}

function packagesOf(root: string) {
  return readdirSync(join(root, 'packages'))
    .map((dir) => join(root, 'packages', dir))
    .filter((dir) => existsSync(join(dir, 'package.json')))
    .map((dir) => ({ dir, manifest: JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) }))
    .filter(({ manifest }) => manifest.private !== true)
    .sort((a, b) => String(a.manifest.name).localeCompare(String(b.manifest.name)))
}

function exportsSurface(root: string): Surface {
  const read = (path: string) => readFileSync(path, 'utf8')
  const out: Record<string, Record<string, Record<string, string>>> = {}
  for (const { dir, manifest } of packagesOf(root)) {
    const entries: Record<string, Record<string, string>> = {}
    for (const [subpath, target] of Object.entries(manifest.exports ?? {})) {
      if (typeof target !== 'string' || !/\.tsx?$/.test(target)) continue
      entries[subpath] = Object.fromEntries(exportsOf(resolve(dir, target), read))
    }
    if (Object.keys(entries).length > 0) out[manifest.name] = entries
  }
  return out
}

function rpcSurface(root: string, entrypoint: string): Surface {
  const file = join(root, 'packages/server/src/index.ts')
  const text = readFileSync(file, 'utf8')
  const methods: Record<string, string> = {}
  walk(programOf(file, text), (node) => {
    if (node.type !== 'TSInterfaceDeclaration' || nameOf(node['id']) !== entrypoint) return
    walk(node['body'], (member) => {
      if (member.type !== 'TSMethodSignature') return
      const name = nameOf(member['key'])
      const start = Number(member['start'])
      const end = Number(member['end'])
      if (name === undefined) return
      methods[name] = text
        .slice(start, end)
        .replace(/\/\*\*[\s\S]*?\*\//g, '')
        .replace(/\s+/g, ' ')
        .replace(/,\s*([)}\]])/g, '$1')
        .trim()
    })
  })
  return methods
}

function cliSurface(root: string): Surface {
  const index = join(root, 'packages/cli/src/index.ts')
  const commands: string[] = []
  walk(programOf(index, readFileSync(index, 'utf8')), (node) => {
    if (node.type !== 'VariableDeclarator' || nameOf(node['id']) !== 'COMMANDS') return
    walk(node['init'], (property) => {
      if (property.type === 'Property' && nameOf(property['key']) === 'name') {
        const name = nameOf(property['value'])
        if (name !== undefined) commands.push(name)
      }
    })
  })
  const flags: Record<string, unknown[]> = {}
  const dir = join(root, 'packages/cli/src/commands')
  for (const file of readdirSync(dir)
    .filter((name) => name.endsWith('.ts'))
    .sort()) {
    const parsers: unknown[] = []
    walk(programOf(file, readFileSync(join(dir, file), 'utf8')), (node) => {
      if (node.type !== 'CallExpression' || nameOf(node['callee']) !== 'parseFlags') return
      const [config] = (node['arguments'] as unknown[]) ?? []
      if (!isNode(config)) return
      const options: Record<string, Record<string, unknown>> = {}
      for (const property of (config['properties'] as unknown[]) ?? []) {
        if (!isNode(property) || nameOf(property['key']) !== 'options') continue
        const value = property['value']
        if (!isNode(value)) continue
        for (const option of (value['properties'] as unknown[]) ?? []) {
          if (!isNode(option)) continue
          const name = nameOf(option['key'])
          const body = option['value']
          if (name === undefined || !isNode(body)) continue
          const described: Record<string, unknown> = {}
          for (const field of (body['properties'] as unknown[]) ?? []) {
            if (!isNode(field)) continue
            const key = nameOf(field['key'])
            const literal = field['value']
            if (
              (key === 'type' || key === 'short' || key === 'multiple') &&
              isNode(literal) &&
              literal.type === 'Literal'
            ) {
              described[key] = literal['value']
            }
          }
          options[name] = described
        }
      }
      parsers.push(options)
    })
    if (parsers.length > 0) flags[file.replace(/\.ts$/, '')] = parsers
  }
  return { commands: commands.sort(), flags }
}

function migrationsSurface(root: string): Surface {
  const dir = join(root, 'packages/server/migrations')
  return Object.fromEntries(
    readdirSync(dir)
      .filter((name) => name.endsWith('.sql'))
      .sort()
      .map((name) => [
        name,
        createHash('sha256')
          .update(readFileSync(join(dir, name)))
          .digest('hex'),
      ]),
  )
}

export async function surfaceOf(root: string): Promise<Record<string, Surface>> {
  const core = await import(pathToFileURL(join(root, 'packages/core/src/index.ts')).href)
  const z: { toJSONSchema(schema: unknown, options: { io: 'input' | 'output' }): Surface } =
    await import(
      pathToFileURL(createRequire(join(root, 'packages/core/package.json')).resolve('zod')).href
    )
  const readApi = await import(
    pathToFileURL(join(root, 'packages/server/src/http/read-api.ts')).href
  )
  const tools = [...core.OPERATIONS]
    .sort((a, b) => String(a.name).localeCompare(String(b.name)))
    .map((operation) => ({
      name: operation.name,
      title: operation.title,
      scopes: [...operation.scopes].sort((a: string, b: string) => a.localeCompare(b)),
      effect: operation.effect,
      input: z.toJSONSchema(operation.input, { io: 'input' }),
      output: z.toJSONSchema(operation.output, { io: 'output' }),
    }))
  const editorial = await import(
    pathToFileURL(join(root, 'packages/server/src/mcp/compact/tools.ts')).href
  )
  const compact = await import(
    pathToFileURL(join(root, 'packages/server/src/mcp/compact/specs.ts')).href
  )
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)
  const sortedScopes = (scopes: readonly string[]) => [...scopes].sort((a, b) => a.localeCompare(b))
  const profiles = {
    '/mcp/editorial': {
      tools: [...editorial.compactTools()].sort(byName).map((tool) => ({
        name: tool.name,
        title: tool.title,
        scopes: [
          ...new Map<string, string[]>(
            tool.alternatives
              .map(sortedScopes)
              .map((scopes: string[]): [string, string[]] => [scopes.join(' '), scopes]),
          ).values(),
        ].sort((a, b) => a.join(' ').localeCompare(b.join(' '))),
        input: compact.lean(z.toJSONSchema(tool.input, { io: 'input' })),
        output: z.toJSONSchema(tool.output, { io: 'output' }),
      })),
      patches: Object.fromEntries(
        compact.PATCH_KINDS.map((kind: string) => [
          kind,
          {
            operation: compact.PATCHES[kind].operation,
            scopes: sortedScopes(compact.patchScopes(kind)),
          },
        ]),
      ),
      reads: compact.READS,
    },
  }
  const parts: Record<string, Surface> = {
    'mcp.json': { tools, implies: core.IMPLIED, profiles },
    'http.json': readApi.openApiDocument(),
    'rpc.json': rpcSurface(root, 'HollwareRpc'),
    'ops.json': rpcSurface(root, 'HollwareOpsRpc'),
    'preview.json': rpcSurface(root, 'HollwarePreviewRpc'),
    'events.json': z.toJSONSchema(core.hollwareEvent, { io: 'output' }),
    'agents.json': z.toJSONSchema(core.agentDelivery, { io: 'output' }),
    'cli.json': cliSurface(root),
    'exports.json': exportsSurface(root),
    'migrations.json': migrationsSurface(root),
  }
  return Object.fromEntries(
    Object.entries(parts).map(([file, part]) => [file, sorted(part) as Surface]),
  )
}

export const textOf = (part: Surface): string => `${JSON.stringify(part, null, 2)}\n`

export async function staleParts(root: string): Promise<string[]> {
  const parts = await surfaceOf(root)
  return Object.entries(parts)
    .filter(([file, part]) => {
      const path = join(root, 'api', file)
      return !existsSync(path) || !isDeepStrictEqual(JSON.parse(readFileSync(path, 'utf8')), part)
    })
    .map(([file]) => file)
}

export async function main(root: string, argv: readonly string[]): Promise<number> {
  if (argv.includes('--write')) {
    mkdirSync(join(root, 'api'), { recursive: true })
    for (const [file, part] of Object.entries(await surfaceOf(root))) {
      writeFileSync(join(root, 'api', file), textOf(part))
    }
    console.log('Wrote api/ from the code.')
    return 0
  }
  const stale = await staleParts(root)
  if (stale.length === 0) {
    console.log('api/ is the public API of the code.')
    return 0
  }
  console.error(
    `api/ differs from the code in ${stale.join(', ')}: run "node scripts/api.ts --write" and commit what changed.`,
  )
  return 1
}

const invoked = process.argv[1]
if (invoked !== undefined && pathToFileURL(resolve(invoked)).href === import.meta.url) {
  main(resolve(import.meta.dirname, '..'), process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error)
      process.exit(1)
    },
  )
}
