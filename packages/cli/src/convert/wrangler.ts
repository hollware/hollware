import { CliError } from '../errors.ts'
import { parseJsoncComments, type JsoncComment, type JsoncPath } from '../jsonc.ts'
import { code, literal, print, quote, type Entry, type Item, type Node } from './print.ts'

type Json = Record<string, unknown>

const INHERITABLE = new Set([
  'name',
  'main',
  'compatibility_date',
  'compatibility_flags',
  'account_id',
  'workers_dev',
  'preview_urls',
  'logpush',
  'placement',
  'limits',
  'observability',
  'routes',
  'route',
  'assets',
  'triggers',
  'migrations',
])

const BINDINGS = new Set([
  'vars',
  'secrets',
  'secrets_store_secrets',
  'kv_namespaces',
  'd1_databases',
  'r2_buckets',
  'services',
  'durable_objects',
  'queues',
  'ratelimits',
  'images',
  'ai',
  'browser',
  'version_metadata',
  'vectorize',
  'analytics_engine_datasets',
  'hyperdrive',
  'send_email',
  'tail_consumers',
])

const TOOLING: Readonly<Record<string, string>> = {
  send_metrics: 'sendMetrics',
  alias: 'alias',
  define: 'define',
  rules: 'rules',
  minify: 'minify',
  keep_names: 'keepNames',
  no_bundle: 'noBundle',
  tsconfig: 'tsconfig',
  upload_source_maps: 'uploadSourceMaps',
  build: 'build',
  dev: 'dev',
  base_dir: 'baseDir',
  find_additional_modules: 'findAdditionalModules',
  preserve_file_names: 'preserveFileNames',
  jsx_factory: 'jsxFactory',
  jsx_fragment: 'jsxFragment',
}

const HOLLWARE_DATABASE = 'DB'

const QUEUE_CONSUMER: Readonly<Record<string, string>> = {
  queue: 'name',
  max_batch_size: 'maxBatchSize',
  max_batch_timeout: 'maxBatchTimeout',
  max_retries: 'maxRetries',
  dead_letter_queue: 'deadLetterQueue',
  max_concurrency: 'maxConcurrency',
  retry_delay: 'retryDelay',
  visibility_timeout_ms: 'visibilityTimeoutMs',
}

export interface Conversion {
  readonly config: string
  readonly tooling: string | undefined
}

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function camel(key: string): string {
  return key.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase())
}

function camelDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value
    return items.map(camelDeep)
  }
  if (!isRecord(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [camel(key), camelDeep(item)]),
  )
}

function pathText(path: JsoncPath): string {
  return path
    .map((part, index) =>
      typeof part === 'number' ? `[${part}]` : index === 0 ? part : `.${part}`,
    )
    .join('')
}

class Comments {
  readonly #all: { comment: JsoncComment; taken: boolean }[]

  constructor(comments: readonly JsoncComment[]) {
    this.#all = comments.map((comment) => ({ comment, taken: false }))
  }

  take(path: JsoncPath, deep: boolean): string[] {
    const lines: string[] = []
    for (const entry of this.#all) {
      const at = entry.comment.path
      if (entry.taken || at === undefined || at.length < path.length) continue
      if (!deep && at.length !== path.length) continue
      if (!path.every((part, index) => at[index] === part)) continue
      entry.taken = true
      lines.push(...entry.comment.lines)
    }
    return lines
  }

  rest(): string[] {
    return this.#all.filter((entry) => !entry.taken).flatMap((entry) => entry.comment.lines)
  }
}

interface Field {
  readonly value: unknown
  readonly path: JsoncPath
}

class Problems {
  readonly paths: string[] = []

  add(path: JsoncPath): void {
    this.paths.push(pathText(path))
  }

  only(value: unknown, path: JsoncPath, allowed: readonly string[]): Json {
    if (!isRecord(value)) {
      this.add(path)
      return {}
    }
    for (const key of Object.keys(value)) if (!allowed.includes(key)) this.add([...path, key])
    return value
  }

  list(value: unknown, path: JsoncPath): unknown[] {
    if (Array.isArray(value)) return value
    this.add(path)
    return []
  }
}

function call(callee: string, ...args: Node[]): Node {
  return { kind: 'call', callee, args }
}

function options(entries: readonly (readonly [string, unknown])[]): Node[] {
  const present = entries.filter(([, value]) => value !== undefined)
  if (present.length === 0) return []
  return [
    {
      kind: 'object',
      entries: present.map(([key, value]) => ({ key, value: literal(value), comments: [] })),
    },
  ]
}

function renamed(item: Json, names: Readonly<Record<string, string>>): Node[] {
  return options(
    Object.entries(item).flatMap(([key, value]) => {
      const name = names[key]
      return name === undefined ? [] : [[name, value] as const]
    }),
  )
}

const ORDER = [
  'name',
  'compatibilityDate',
  'compatibilityFlags',
  'entrypoint',
  'workersDev',
  'previewUrls',
  'logpush',
  'placement',
  'limits',
  'observability',
]

class WorkerBuilder {
  readonly env: Entry[] = []
  readonly vars: Entry[] = []
  readonly triggers: Item[] = []
  readonly domains: Item[] = []
  readonly exports: Entry[] = []
  readonly props = new Map<string, Entry>()
  exportComments: string[] = []
  accountId: unknown
  main: string | undefined

  readonly comments: Comments
  readonly problems: Problems

  constructor(comments: Comments, problems: Problems) {
    this.comments = comments
    this.problems = problems
  }

  prop(key: string, value: Node, path: JsoncPath): void {
    this.props.set(key, { key, value, comments: this.comments.take(path, true) })
  }

  each(
    field: Field,
    allowed: readonly string[],
    use: (item: Json, path: JsoncPath, comments: string[]) => void,
  ): void {
    const head = this.comments.take(field.path, false)
    this.problems.list(field.value, field.path).forEach((raw, index) => {
      const path = [...field.path, index]
      const item = this.problems.only(raw, path, allowed)
      use(item, path, [...(index === 0 ? head : []), ...this.comments.take(path, true)])
    })
  }

  named(item: Json, path: JsoncPath, key: string, node: Node, comments: string[]): void {
    const name = item[key]
    if (typeof name !== 'string') return this.problems.add([...path, key])
    this.env.push({ key: name, value: node, comments })
  }

  single(field: Field, node: Node): void {
    const item = this.problems.only(field.value, field.path, ['binding'])
    this.named(item, field.path, 'binding', node, this.comments.take(field.path, true))
  }

  build(fields: ReadonlyMap<string, Field>): Node {
    const name = fields.get('name')?.value
    for (const [key, field] of fields) this.field(key, field, typeof name === 'string' ? name : '')
    const entries: Entry[] = ORDER.flatMap((key) => {
      const entry = this.props.get(key)
      return entry === undefined ? [] : [entry]
    })
    if (this.domains.length > 0) {
      entries.push({ key: 'domains', value: { kind: 'array', items: this.domains }, comments: [] })
    }
    const assets = this.props.get('assets')
    if (assets !== undefined) entries.push(assets)
    if (this.triggers.length > 0) {
      entries.push({
        key: 'triggers',
        value: { kind: 'array', items: this.triggers },
        comments: [],
      })
    }
    const tail = this.props.get('tailConsumers')
    if (tail !== undefined) entries.push(tail)
    const env = [...this.vars, ...this.env]
    if (env.length > 0) {
      entries.push({
        key: 'env',
        value: { kind: 'object', entries: env, expand: true },
        comments: [],
      })
    }
    if (this.exports.length > 0) {
      entries.push({
        key: 'exports',
        value: { kind: 'object', entries: this.exports, expand: true },
        comments: this.exportComments,
      })
    }
    return { kind: 'object', entries, expand: true }
  }

  field(key: string, field: Field, workerName: string): void {
    const { value, path } = field
    switch (key) {
      case 'name':
      case 'compatibility_date':
      case 'compatibility_flags':
      case 'workers_dev':
      case 'preview_urls':
      case 'logpush':
        return this.prop(camel(key), literal(value), path)
      case 'placement':
      case 'limits':
      case 'observability':
        return this.prop(camel(key), literal(camelDeep(value)), path)
      case 'account_id':
        this.accountId = value
        this.comments.take(path, true)
        return
      case 'main': {
        if (typeof value !== 'string') return this.problems.add(path)
        this.main = value.startsWith('./') || value.startsWith('../') ? value : `./${value}`
        return this.prop('entrypoint', code('entrypoint'), path)
      }
      case 'route':
      case 'routes':
        return this.routes(field)
      case 'triggers':
        return this.crons(field)
      case 'queues':
        return this.queues(field)
      case 'assets':
        return this.assets(field)
      case 'vars':
        return this.vars_(field)
      case 'secrets': {
        const secrets = this.problems.only(value, path, ['required'])
        const head = this.comments.take(path, true)
        const required: JsoncPath = [...path, 'required']
        this.problems.list(secrets['required'] ?? [], required).forEach((name, index) => {
          if (typeof name !== 'string') return this.problems.add([...required, index])
          this.vars.push({
            key: name,
            value: call('bindings.secret'),
            comments: index === 0 ? head : [],
          })
        })
        return
      }
      case 'secrets_store_secrets':
        return this.each(field, ['binding', 'store_id', 'secret_name'], (item, at, comments) => {
          const names = { store_id: 'storeId', secret_name: 'secretName' }
          const node = call('bindings.secretsStoreSecret', ...renamed(item, names))
          this.named(item, at, 'binding', node, comments)
        })
      case 'kv_namespaces':
        return this.each(field, ['binding', 'id'], (item, at, comments) =>
          this.named(
            item,
            at,
            'binding',
            call('bindings.kv', ...renamed(item, { id: 'id' })),
            comments,
          ),
        )
      case 'd1_databases':
        return this.each(
          field,
          ['binding', 'database_name', 'database_id', 'migrations_dir'],
          (item, at, comments) => {
            if (item['migrations_dir'] !== undefined && item['binding'] !== HOLLWARE_DATABASE) {
              this.problems.add([...at, 'migrations_dir'])
            }
            const names = { database_name: 'name', database_id: 'id' }
            this.named(item, at, 'binding', call('bindings.d1', ...renamed(item, names)), comments)
          },
        )
      case 'r2_buckets':
        return this.each(
          field,
          ['binding', 'bucket_name', 'jurisdiction'],
          (item, at, comments) => {
            const names = { bucket_name: 'name', jurisdiction: 'jurisdiction' }
            this.named(item, at, 'binding', call('bindings.r2', ...renamed(item, names)), comments)
          },
        )
      case 'services':
        return this.each(field, ['binding', 'service', 'entrypoint'], (item, at, comments) => {
          const shape = options([
            ['worker', item['service']],
            ['exportName', item['entrypoint']],
          ])
          this.named(item, at, 'binding', call('bindings.worker', ...shape), comments)
        })
      case 'durable_objects':
        return this.durableObjects(field, workerName)
      case 'ratelimits':
        return this.each(field, ['name', 'namespace_id', 'simple'], (item, at, comments) => {
          const names = { namespace_id: 'namespace', simple: 'simple' }
          this.named(
            item,
            at,
            'name',
            call('bindings.rateLimit', ...renamed(item, names)),
            comments,
          )
        })
      case 'vectorize':
        return this.each(field, ['binding', 'index_name'], (item, at, comments) => {
          const node = call('bindings.vectorize', ...renamed(item, { index_name: 'name' }))
          this.named(item, at, 'binding', node, comments)
        })
      case 'analytics_engine_datasets':
        return this.each(field, ['binding', 'dataset'], (item, at, comments) => {
          const node = call(
            'bindings.analyticsEngineDataset',
            ...renamed(item, { dataset: 'name' }),
          )
          this.named(item, at, 'binding', node, comments)
        })
      case 'hyperdrive':
        return this.each(field, ['binding', 'id'], (item, at, comments) => {
          const node = call('bindings.hyperdrive', ...renamed(item, { id: 'id' }))
          this.named(item, at, 'binding', node, comments)
        })
      case 'send_email': {
        const names = {
          destination_address: 'destinationAddress',
          allowed_destination_addresses: 'allowedDestinationAddresses',
          allowed_sender_addresses: 'allowedSenderAddresses',
        }
        return this.each(field, ['name', ...Object.keys(names)], (item, at, comments) =>
          this.named(
            item,
            at,
            'name',
            call('bindings.sendEmail', ...renamed(item, names)),
            comments,
          ),
        )
      }
      case 'images':
        return this.single(field, call('bindings.images'))
      case 'ai':
        return this.single(field, call('bindings.ai'))
      case 'browser':
        return this.single(field, call('bindings.browser'))
      case 'version_metadata':
        return this.single(field, call('bindings.versionMetadata'))
      case 'tail_consumers': {
        const consumers = this.problems.list(value, path).map((item, index) => {
          const consumer = this.problems.only(item, [...path, index], ['service'])
          return { worker: consumer['service'] }
        })
        return this.prop('tailConsumers', literal(consumers), path)
      }
      case 'migrations':
        return this.migrations(field)
      default:
        return this.problems.add(path)
    }
  }

  crons(field: Field): void {
    const triggers = this.problems.only(field.value, field.path, ['crons'])
    const crons: JsoncPath = [...field.path, 'crons']
    const head = [...this.comments.take(field.path, false), ...this.comments.take(crons, false)]
    this.problems.list(triggers['crons'] ?? [], crons).forEach((schedule, index) => {
      const comments = [
        ...(index === 0 ? head : []),
        ...this.comments.take([...crons, index], true),
      ]
      const node = call('triggers.scheduled', ...options([['schedule', schedule]]))
      this.triggers.push({ value: node, comments })
    })
  }

  assets(field: Field): void {
    const assets = this.problems.only(field.value, field.path, [
      'binding',
      'directory',
      'run_worker_first',
      'not_found_handling',
      'html_handling',
    ])
    const comments = this.comments.take(field.path, true)
    const binding = assets['binding']
    if (typeof binding === 'string') {
      this.env.push({ key: binding, value: call('bindings.assets'), comments: [] })
    }
    const [shape] = options([
      ['htmlHandling', assets['html_handling']],
      ['notFoundHandling', assets['not_found_handling']],
      ['runWorkerFirst', assets['run_worker_first']],
    ])
    if (shape !== undefined) this.props.set('assets', { key: 'assets', value: shape, comments })
  }

  vars_(field: Field): void {
    const { value, path } = field
    if (!isRecord(value)) return this.problems.add(path)
    const head = this.comments.take(path, false)
    Object.entries(value).forEach(([name, item], index) => {
      const node =
        typeof item === 'string'
          ? call('bindings.text', code(quote(item)))
          : call('bindings.json', literal(item))
      const comments = [...(index === 0 ? head : []), ...this.comments.take([...path, name], true)]
      this.vars.push({ key: name, value: node, comments })
    })
  }

  durableObjects(field: Field, workerName: string): void {
    const objects = this.problems.only(field.value, field.path, ['bindings'])
    const head = this.comments.take(field.path, false)
    const inner: Field = { value: objects['bindings'] ?? [], path: [...field.path, 'bindings'] }
    this.each(inner, ['name', 'class_name', 'script_name'], (item, at, comments) => {
      const node = call(
        'bindings.durableObject',
        ...options([
          ['worker', item['script_name'] ?? workerName],
          ['exportName', item['class_name']],
        ]),
      )
      this.named(item, at, 'name', node, [...head.splice(0), ...comments])
    })
  }

  routes(field: Field): void {
    const list: readonly unknown[] = Array.isArray(field.value) ? field.value : [field.value]
    const head = this.comments.take(field.path, false)
    list.forEach((route, index) => {
      const path = Array.isArray(field.value) ? [...field.path, index] : field.path
      const comments = [...(index === 0 ? head : []), ...this.comments.take(path, true)]
      if (typeof route === 'string') {
        const node = call('triggers.fetch', ...options([['pattern', route]]))
        this.triggers.push({ value: node, comments })
        return
      }
      const item = this.problems.only(route, path, [
        'pattern',
        'custom_domain',
        'zone_name',
        'zone_id',
      ])
      if (item['custom_domain'] === true) {
        if (item['zone_name'] !== undefined || item['zone_id'] !== undefined)
          this.problems.add(path)
        this.domains.push({ value: literal(item['pattern']), comments })
        return
      }
      const node = call(
        'triggers.fetch',
        ...options([
          ['pattern', item['pattern']],
          ['zone', item['zone_name'] ?? item['zone_id']],
        ]),
      )
      this.triggers.push({ value: node, comments })
    })
  }

  queues(field: Field): void {
    const queues = this.problems.only(field.value, field.path, ['producers', 'consumers'])
    const head = this.comments.take(field.path, false)
    const producers: Field = {
      value: queues['producers'] ?? [],
      path: [...field.path, 'producers'],
    }
    this.each(producers, ['binding', 'queue', 'delivery_delay'], (item, at, comments) => {
      const names = { queue: 'name', delivery_delay: 'deliveryDelay' }
      const node = call('bindings.queue', ...renamed(item, names))
      this.named(item, at, 'binding', node, [...head.splice(0), ...comments])
    })
    const consumers: Field = {
      value: queues['consumers'] ?? [],
      path: [...field.path, 'consumers'],
    }
    this.each(consumers, Object.keys(QUEUE_CONSUMER), (item, _at, comments) => {
      const node = call('triggers.queue', ...renamed(item, QUEUE_CONSUMER))
      this.triggers.push({ value: node, comments: [...head.splice(0), ...comments] })
    })
  }

  migrations(field: Field): void {
    const state = new Map<string, Node>()
    this.exportComments = this.comments.take(field.path, true)
    const allowed = [
      'tag',
      'new_sqlite_classes',
      'new_classes',
      'renamed_classes',
      'deleted_classes',
    ]
    const created = (storage: string) =>
      call('exports.durableObject', ...options([['storage', storage]]))
    this.problems.list(field.value, field.path).forEach((raw, index) => {
      const path = [...field.path, index]
      const migration = this.problems.only(raw, path, allowed)
      const names = (key: string): unknown[] =>
        this.problems.list(migration[key] ?? [], [...path, key])
      for (const name of names('new_sqlite_classes')) state.set(String(name), created('sqlite'))
      for (const name of names('new_classes')) state.set(String(name), created('legacy-kv'))
      names('renamed_classes').forEach((rename, at) => {
        const item = this.problems.only(rename, [...path, 'renamed_classes', at], ['from', 'to'])
        const from = String(item['from'])
        const to = String(item['to'])
        state.set(to, state.get(from) ?? created('sqlite'))
        const moved = options([
          ['state', 'renamed'],
          ['renamedTo', to],
        ])
        state.set(from, call('exports.durableObject', ...moved))
      })
      for (const name of names('deleted_classes')) {
        state.set(String(name), call('exports.durableObject', ...options([['state', 'deleted']])))
      }
    })
    for (const [name, node] of state) this.exports.push({ key: name, value: node, comments: [] })
  }
}

function effective(top: Json, envName: string | undefined, problems: Problems): Map<string, Field> {
  const fields = new Map<string, Field>()
  if (envName === undefined) {
    for (const [key, value] of Object.entries(top)) {
      if (key === '$schema' || key === 'env' || key in TOOLING) continue
      if (!INHERITABLE.has(key) && !BINDINGS.has(key)) problems.add([key])
      else fields.set(key, { value, path: [key] })
    }
    return fields
  }
  const own = isRecord(top['env']) ? top['env'][envName] : undefined
  if (!isRecord(own)) {
    problems.add(['env', envName])
    return fields
  }
  for (const [key, value] of Object.entries(own)) {
    if (!INHERITABLE.has(key) && !BINDINGS.has(key)) problems.add(['env', envName, key])
    else fields.set(key, { value, path: ['env', envName, key] })
  }
  for (const [key, value] of Object.entries(top)) {
    if (!INHERITABLE.has(key) || fields.has(key)) continue
    const inherited = key === 'name' ? `${String(value)}-${envName}` : value
    fields.set(key, { value: inherited, path: [key] })
  }
  return fields
}

function config(builder: WorkerBuilder, fields: ReadonlyMap<string, Field>): Node {
  const worker = builder.build(fields)
  const entries: Entry[] = []
  if (builder.accountId !== undefined) {
    entries.push({ key: 'accountId', value: literal(builder.accountId), comments: [] })
  }
  entries.push({ key: 'worker', value: worker, comments: [] })
  return { kind: 'object', entries, expand: true }
}

function callsOf(node: Node): string[] {
  if (node.kind === 'code') return []
  if (node.kind === 'call') return [node.callee, ...node.args.flatMap(callsOf)]
  const inner = node.kind === 'object' ? node.entries : node.items
  return inner.flatMap((entry) => callsOf(entry.value))
}

function importOf(nodes: readonly Node[]): string {
  const calls = nodes.flatMap(callsOf)
  const helpers = ['bindings', 'defineConfig', 'exports', 'triggers'].filter(
    (name) => name === 'defineConfig' || calls.some((callee) => callee.startsWith(`${name}.`)),
  )
  return `import { ${helpers.join(', ')} } from 'cf/config'\n`
}

function tooling(top: Json): string | undefined {
  const entries = Object.entries(top).flatMap(([key, value]) => {
    const name = TOOLING[key]
    if (name === undefined) return []
    return [[name, key === 'build' || key === 'dev' ? camelDeep(value) : value] as const]
  })
  const [shape] = options(entries)
  if (shape === undefined) return undefined
  const body = print(call('defineWranglerConfig', shape), 0, 'export default '.length, 0)
  return `import { defineWranglerConfig } from 'wrangler/experimental-config'\n\nexport default ${body}\n`
}

export function convertWrangler(text: string, file: string): Conversion {
  let parsed: { value: unknown; comments: JsoncComment[] }
  try {
    parsed = parseJsoncComments(text)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new CliError(`${file} is not valid JSON with comments: ${reason}`)
  }
  const top = parsed.value
  if (!isRecord(top)) throw new CliError(`${file} holds no object.`)
  if (typeof top['name'] !== 'string' || typeof top['compatibility_date'] !== 'string') {
    throw new CliError(
      `${file} needs a "name" and a "compatibility_date" to become a cloudflare.config.ts.`,
    )
  }
  const comments = new Comments(parsed.comments)
  const problems = new Problems()
  for (const key of [...Object.keys(TOOLING), '$schema']) comments.take([key], true)

  const fallback = new WorkerBuilder(comments, problems)
  const base = config(fallback, effective(top, undefined, problems))
  const envs = isRecord(top['env']) ? Object.keys(top['env']) : []
  const modes = envs.map((name) => {
    const builder = new WorkerBuilder(comments, problems)
    return { name, node: config(builder, effective(top, name, problems)), builder }
  })
  if (new Set([fallback.main, ...modes.map((mode) => mode.builder.main)]).size > 1) {
    problems.add(['main'])
  }
  if (problems.paths.length > 0) {
    throw new CliError(
      `${file} has what hollware convert-config cannot convert: ${problems.paths.join(', ')}. Convert it by hand, or with "cf migrate --wrangler-config ${file}".`,
    )
  }

  const body =
    modes.length === 0
      ? `export default defineConfig(${print(base, 0, 0, 0)})\n`
      : `export default defineConfig(({ mode }) => {\n${modes
          .map(
            ({ name, node }) =>
              `  if (mode === ${quote(name)}) {\n    return ${print(node, 4, 11, 0)}\n  }\n`,
          )
          .join('')}  return ${print(base, 2, 9, 0)}\n})\n`
  const header = comments
    .rest()
    .map((line) => `${line}\n`)
    .join('')
  const entry =
    fallback.main === undefined
      ? ''
      : `import * as entrypoint from ${quote(fallback.main)} with { type: 'cf-worker' }\n`
  return {
    config: `${header}${importOf([base, ...modes.map((mode) => mode.node)])}${entry}\n${body}`,
    tooling: tooling(top),
  }
}
