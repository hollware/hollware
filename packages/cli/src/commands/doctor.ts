import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseFlags } from '../args.ts'
import { chooseTarget, DEFAULT_BINDING, query, type Target } from '../d1.ts'
import { CliError } from '../errors.ts'
import type { Io } from '../io.ts'
import { parseJsonc } from '../jsonc.ts'
import { ownerQuery } from '../sql.ts'
import { failureReason } from '../wrangler.ts'
import { parsePendingMigrations } from './migrate.ts'

export const DOCTOR_USAGE = [
  'Usage: hollware doctor [--local | --remote] [--json]',
  '',
  'Checks the project in the current directory: its wrangler.jsonc, the bindings and flags',
  'Hollware needs, the built files of the admin, the migrations of the database and its owner.',
  'Each problem comes with what to do about it. Exits with code 1 when something is wrong.',
  '',
  'Options:',
  '  --local   Check the local database (the default)',
  '  --remote  Check the database in Cloudflare, and that no R2 bucket is open to the internet',
  '  --json    One JSON object on stdout: { ok, checks: [{ name, ok, message, fix }] }; the exit code',
  '            is the same (fix is "" for a check that passed)',
  '  --help    Show this help',
].join('\n')

export const REQUIRED_FLAGS = [
  'no_nodejs_compat',
  'no_nodejs_compat_v2',
  'global_fetch_strictly_public',
] as const

export interface Finding {
  readonly name: string
  readonly ok: boolean
  readonly what: string
  readonly fix?: string
}

const pass = (name: string, what: string): Finding => ({ name, ok: true, what })
const fail = (name: string, what: string, fix: string): Finding => ({ name, ok: false, what, fix })

type Json = Record<string, unknown>

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function records(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

export function checkConfig(cwd: string, config: Json): Finding[] {
  const findings: Finding[] = []
  const flags = Array.isArray(config['compatibility_flags']) ? config['compatibility_flags'] : []
  const missing = REQUIRED_FLAGS.filter((flag) => !flags.includes(flag))
  findings.push(
    missing.length === 0
      ? pass('compatibility-flags', `compatibility_flags has ${REQUIRED_FLAGS.join(', ')}`)
      : fail(
          'compatibility-flags',
          `compatibility_flags lacks ${missing.join(', ')}`,
          `Add ${missing.map((flag) => `"${flag}"`).join(', ')} to compatibility_flags in wrangler.jsonc.`,
        ),
  )

  const vars = isRecord(config['vars']) ? config['vars'] : {}
  const url = vars['HOLLWARE_PUBLIC_URL']
  const urlOk =
    typeof url === 'string' && URL.canParse(url) && /^https?:$/.test(new URL(url).protocol)
  findings.push(
    urlOk
      ? pass('public-url', `HOLLWARE_PUBLIC_URL is ${new URL(url).origin}`)
      : fail(
          'public-url',
          'HOLLWARE_PUBLIC_URL is missing or is no http or https URL',
          'Set vars.HOLLWARE_PUBLIC_URL in wrangler.jsonc to the public URL of the Worker, such as https://cms.example.com.',
        ),
  )

  const db = records(config['d1_databases']).find((entry) => entry['binding'] === DEFAULT_BINDING)
  const migrationsDir =
    db !== undefined && typeof db['migrations_dir'] === 'string'
      ? join(cwd, db['migrations_dir'])
      : undefined
  const migrations =
    migrationsDir !== undefined && existsSync(migrationsDir)
      ? readdirSync(migrationsDir).filter((name) => name.endsWith('.sql'))
      : []
  findings.push(
    db === undefined
      ? fail(
          'd1-binding',
          `there is no D1 binding "${DEFAULT_BINDING}"`,
          'Add it to d1_databases in wrangler.jsonc, as the starter has it.',
        )
      : migrations.length === 0
        ? fail(
            'd1-binding',
            `the D1 binding "${DEFAULT_BINDING}" has no migrations in its migrations_dir`,
            'Set migrations_dir to "node_modules/@hollware/server/migrations", and install the dependencies.',
          )
        : pass(
            'd1-binding',
            `the D1 binding "${DEFAULT_BINDING}" has ${migrations.length} migrations`,
          ),
  )

  const kv = records(config['kv_namespaces']).some((entry) => entry['binding'] === 'OAUTH_KV')
  findings.push(
    kv
      ? pass('kv-binding', 'the KV binding "OAUTH_KV" is there')
      : fail(
          'kv-binding',
          'there is no KV binding "OAUTH_KV", which the OAuth server needs',
          'Add { "binding": "OAUTH_KV" } to kv_namespaces in wrangler.jsonc.',
        ),
  )

  const objects = isRecord(config['durable_objects']) ? config['durable_objects'] : {}
  const sites = records(objects['bindings']).some(
    (entry) =>
      entry['name'] === 'SITES' &&
      entry['class_name'] === 'SiteStore' &&
      entry['script_name'] === undefined,
  )
  const sqlite = records(config['migrations']).some(
    (entry) =>
      Array.isArray(entry['new_sqlite_classes']) &&
      entry['new_sqlite_classes'].includes('SiteStore'),
  )
  findings.push(
    sites && sqlite
      ? pass('sites-binding', 'the Durable Object binding "SITES" holds a SiteStore for each site')
      : fail(
          'sites-binding',
          sites
            ? 'no migration of wrangler.jsonc makes SiteStore a class with SQLite storage'
            : 'there is no Durable Object binding "SITES" of the class SiteStore, where each site keeps its content',
          'Add "durable_objects": { "bindings": [{ "name": "SITES", "class_name": "SiteStore" }] } and "migrations": [{ "tag": "v1", "new_sqlite_classes": ["SiteStore"] }] to wrangler.jsonc, and export { SiteStore } from \'@hollware/server\' in the main module, as the starter has them.',
        ),
  )

  const buckets = records(config['r2_buckets'])
  const media = buckets.some((entry) => entry['binding'] === 'MEDIA')
  findings.push(
    media
      ? pass('media-bucket', 'the R2 bucket "MEDIA" keeps the images of the sites')
      : fail(
          'media-bucket',
          'there is no R2 bucket "MEDIA", so upload_asset answers unavailable',
          'Add { "binding": "MEDIA", "bucket_name": "<name>-media" } to r2_buckets in wrangler.jsonc; hollware deploy creates the bucket.',
        ),
  )
  findings.push(
    pass(
      'backups-bucket',
      buckets.some((entry) => entry['binding'] === 'BACKUPS')
        ? 'the R2 bucket "BACKUPS" keeps the daily backups, apart from the images'
        : 'there is no R2 bucket "BACKUPS": the daily backups share the bucket of the images (add { "binding": "BACKUPS", "bucket_name": "<name>-backups" } to r2_buckets to keep them apart)',
    ),
  )
  const images = isRecord(config['images']) && config['images']['binding'] === 'IMAGES'
  findings.push(
    pass(
      'images-binding',
      images
        ? 'the Images binding "IMAGES" converts each image once, by the media setting of its site'
        : 'there is no Images binding "IMAGES": images are kept as they come, unconverted (add "images": { "binding": "IMAGES" } to convert them)',
    ),
  )

  const triggers = isRecord(config['triggers']) ? config['triggers'] : {}
  const crons = Array.isArray(triggers['crons']) ? triggers['crons'] : []
  findings.push(
    crons.length > 0
      ? pass('cron', `the cron runs ${crons.join(', ')}`)
      : fail(
          'cron',
          'there is no cron trigger, so scheduled entries are never published',
          'Add "triggers": { "crons": ["* * * * *"] } to wrangler.jsonc, as the starter has it.',
        ),
  )

  const queues = isRecord(config['queues']) ? config['queues'] : {}
  const producer = records(queues['producers']).find((entry) => entry['binding'] === 'EVENTS')
  const consumers = records(queues['consumers'])
  const consumer = consumers.find(
    (entry) => producer !== undefined && entry['queue'] === producer['queue'],
  )
  findings.push(
    producer !== undefined && consumer !== undefined
      ? pass(
          'events-queue',
          `the queue "${String(producer['queue'])}" carries the events of publications`,
        )
      : fail(
          'events-queue',
          producer === undefined
            ? 'there is no queue producer "EVENTS", so webhooks and IndexNow wait for the cron'
            : `the queue "${String(producer['queue'])}" has no consumer here, so its events are never delivered`,
          'Add the producer { "binding": "EVENTS", "queue": "<name>-events" } and its consumer to queues in wrangler.jsonc, as the starter has them.',
        ),
  )
  if (consumer !== undefined) {
    const queue = String(consumer['queue'])
    const deadLetters = `${queue}-dlq`
    const named = consumer['dead_letter_queue'] === deadLetters
    findings.push(
      named && consumers.some((entry) => entry['queue'] === deadLetters)
        ? pass(
            'dead-letters',
            `the queue "${deadLetters}" keeps the events given up on, for the admin to send again`,
          )
        : fail(
            'dead-letters',
            named
              ? `nothing here consumes "${deadLetters}", so the events given up on are lost after four days`
              : `the consumer of "${queue}" has no "dead_letter_queue": "${deadLetters}", so an event it gives up on is lost`,
            `Give the consumer of "${queue}" "dead_letter_queue": "${deadLetters}", and add the consumer { "queue": "${deadLetters}" } to queues in wrangler.jsonc, as the starter has them.`,
          ),
    )
  }

  const limited = records(config['ratelimits']).some(
    (entry) => entry['name'] === 'HOLLWARE_RATE_LIMIT',
  )
  findings.push(
    limited
      ? pass('rate-limit', 'the rate limit "HOLLWARE_RATE_LIMIT" guards sign-in and tokens')
      : fail(
          'rate-limit',
          'there is no rate limit "HOLLWARE_RATE_LIMIT", so sign-in and the token endpoint take any number of tries',
          'Add { "name": "HOLLWARE_RATE_LIMIT", "namespace_id": "1001", "simple": { "limit": 60, "period": 60 } } to ratelimits in wrangler.jsonc.',
        ),
  )

  const assets = isRecord(config['assets']) ? config['assets'] : undefined
  const directory = typeof assets?.['directory'] === 'string' ? assets['directory'] : undefined
  const admin = directory !== undefined && existsSync(join(cwd, directory, 'admin'))
  findings.push(
    admin
      ? pass('admin-assets', 'the admin is built, in the static assets')
      : fail(
          'admin-assets',
          'the static assets do not hold the admin',
          'Install the dependencies; assets.directory of wrangler.jsonc must be "node_modules/@hollware/admin/dist/client".',
        ),
  )
  return findings
}

const CONFIG_FILES = ['hollware.config.ts', join('src', 'worker.ts'), join('src', 'index.ts')]

export function providerSecrets(cwd: string): string[] {
  const names = new Set<string>()
  for (const file of CONFIG_FILES) {
    const path = join(cwd, file)
    if (!existsSync(path)) continue
    const text = readFileSync(path, 'utf8')
    for (const match of text.matchAll(/["']?clientSecret["']?\s*:\s*["']([A-Z][A-Z0-9_]*)["']/g)) {
      if (match[1] !== undefined) names.add(match[1])
    }
  }
  return [...names].sort()
}

function devVars(cwd: string): Set<string> {
  const path = join(cwd, '.dev.vars')
  if (!existsSync(path)) return new Set()
  return new Set(
    readFileSync(path, 'utf8')
      .split('\n')
      .map((line) => /^\s*([A-Z][A-Z0-9_]*)\s*=/.exec(line)?.[1])
      .filter((name) => name !== undefined),
  )
}

export function checkProviderSecrets(cwd: string, config: Json, target: Target): Finding[] {
  const names = providerSecrets(cwd)
  if (names.length === 0 || target !== 'local') return []
  const vars = isRecord(config['vars']) ? config['vars'] : {}
  const local = devVars(cwd)
  const missing = names.filter((name) => !(name in vars) && !local.has(name))
  return [
    missing.length === 0
      ? pass(
          'provider-secrets',
          `the secrets of the sign-in providers are set: ${names.join(', ')}`,
        )
      : fail(
          'provider-secrets',
          `the config names ${missing.join(', ')}, which neither .dev.vars nor vars sets, so sign-in through that provider fails`,
          `Add ${missing.map((name) => `${name}=…`).join(', ')} to .dev.vars, and run wrangler secret put ${missing[0] ?? ''} before you deploy.`,
        ),
  ]
}

async function checkDatabase(io: Io, target: Target): Promise<Finding[]> {
  const listed = await io.wrangler(['d1', 'migrations', 'list', DEFAULT_BINDING, `--${target}`])
  if (listed.code !== 0) {
    return [
      fail(
        'migrations-list',
        `wrangler could not list the migrations of the ${target} database: ${failureReason(listed)}`,
        target === 'remote'
          ? 'Run "wrangler login", then "hollware deploy".'
          : 'Check wrangler.jsonc.',
      ),
    ]
  }
  const pending = parsePendingMigrations(listed.stdout)
  if (pending.length > 0) {
    return [
      fail(
        'migrations',
        `the ${target} database lacks ${pending.length} ${pending.length === 1 ? 'migration' : 'migrations'}`,
        `Run "hollware migrate --${target}".`,
      ),
    ]
  }
  const [owners = []] = await query(io.wrangler, DEFAULT_BINDING, target, ownerQuery())
  return [
    pass('migrations', `the ${target} database has every migration`),
    owners.length > 0
      ? pass('owner', `the ${target} database has an owner`)
      : fail(
          'owner',
          `the ${target} database has no owner yet`,
          `Run "hollware init --site <key> --${target}", with the key your site is to have, such as my-site.`,
        ),
    ...(target === 'remote' ? [await databaseSize(io)] : []),
  ]
}

function bytesOf(stdout: string): number | null {
  try {
    const info: unknown = JSON.parse(stdout)
    const size: unknown =
      typeof info === 'object' && info !== null ? Reflect.get(info, 'database_size') : undefined
    return typeof size === 'number' ? size : null
  } catch {
    return null
  }
}

async function databaseSize(io: Io): Promise<Finding> {
  const info = await io.wrangler(['d1', 'info', DEFAULT_BINDING, '--json'])
  const bytes = info.code === 0 ? bytesOf(info.stdout) : null
  return pass(
    'database-size',
    bytes === null
      ? 'wrangler did not say how big the remote database is'
      : `the remote database holds ${(Math.round(bytes / 100_000) / 10).toFixed(1)} MB, of the 500 MB a D1 database holds on the Free plan, or 10 GB on Paid`,
  )
}

const DEV_URL_OFF = /Public access via the r2\.dev URL is disabled/
const NO_DOMAINS = /There are no custom domains connected to this bucket/

async function answerOf(io: Io, args: string[]): Promise<{ code: number; text: string }> {
  try {
    const result = await io.wrangler(args)
    return { code: result.code, text: `${result.stdout}\n${result.stderr}` }
  } catch (error) {
    return { code: 1, text: String(error) }
  }
}

async function checkBucketsPrivate(io: Io, config: Json): Promise<Finding[]> {
  const names = records(config['r2_buckets']).flatMap((entry) =>
    typeof entry['bucket_name'] === 'string' ? [entry['bucket_name']] : [],
  )
  const findings: Finding[] = []
  for (const name of names) {
    const devUrl = await answerOf(io, ['r2', 'bucket', 'dev-url', 'get', name])
    const domains = await answerOf(io, ['r2', 'bucket', 'domain', 'list', name])
    const open = [
      ...(devUrl.code === 0 && DEV_URL_OFF.test(devUrl.text) ? [] : ['its r2.dev URL is off']),
      ...(domains.code === 0 && NO_DOMAINS.test(domains.text) ? [] : ['it has no custom domain']),
    ]
    findings.push(
      open.length === 0
        ? pass(
            'bucket-private',
            `the R2 bucket "${name}" is reached only through the Worker: no r2.dev URL, no custom domain`,
          )
        : fail(
            'bucket-private',
            `the R2 bucket "${name}" may be open to the internet: wrangler did not confirm that ${open.join(' and ')}`,
            `Run "wrangler r2 bucket dev-url disable ${name}" and remove what "wrangler r2 bucket domain list ${name}" lists: the Worker serves the files, and backups and originals only to a token.`,
          ),
    )
  }
  return findings
}

export async function doctor(argv: readonly string[], io: Io): Promise<number> {
  const { values } = parseFlags({
    args: [...argv],
    allowPositionals: false,
    options: {
      local: { type: 'boolean' },
      remote: { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (values.help === true) {
    io.out(DOCTOR_USAGE)
    return 0
  }
  const target = chooseTarget(values)
  const file = join(io.cwd, 'wrangler.jsonc')
  if (!existsSync(file)) {
    throw new CliError(`${file} is missing: run hollware doctor in the directory of the project.`)
  }
  let config: unknown
  try {
    config = parseJsonc(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new CliError(`wrangler.jsonc is not valid JSONC: ${String(error)}`)
  }
  if (!isRecord(config)) throw new CliError('wrangler.jsonc holds no object.')

  const findings = [
    ...checkConfig(io.cwd, config),
    ...checkProviderSecrets(io.cwd, config, target),
    ...(await checkDatabase(io, target)),
    ...(target === 'remote' ? await checkBucketsPrivate(io, config) : []),
  ]
  const failed = findings.filter((finding) => !finding.ok).length
  if (values.json === true) {
    io.out(
      JSON.stringify({
        ok: failed === 0,
        checks: findings.map((finding) => ({
          name: finding.name,
          ok: finding.ok,
          message: finding.what,
          fix: finding.fix ?? '',
        })),
      }),
    )
    return failed === 0 ? 0 : 1
  }
  io.out(
    findings
      .map((finding) =>
        finding.ok ? `ok    ${finding.what}` : `FAIL  ${finding.what}\n      ${finding.fix ?? ''}`,
      )
      .join('\n'),
  )
  if (failed === 0) {
    io.out('Everything Hollware needs is in place.')
    return 0
  }
  io.err(`hollware doctor: ${failed} ${failed === 1 ? 'problem' : 'problems'} to fix.`)
  return 1
}
