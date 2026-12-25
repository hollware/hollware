import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseFlags } from '../args.ts'
import { CONFIG_FILE, requireProjectConfig } from '../cloudflare-config.ts'
import { query, resolveDatabase } from '../d1.ts'
import { CliError } from '../errors.ts'
import type { Io } from '../io.ts'
import { publicUrlOf } from '../public-url.ts'
import { ownerQuery } from '../sql.ts'
import { failureReason, stripAnsi } from '../wrangler.ts'
import { migrate } from './migrate.ts'

export const DEPLOY_USAGE = [
  'Usage: hollware deploy [--url <url>]',
  '',
  'Builds the project with its vp, uploads the build with its cf ("cf deploy --prebuilt"), and',
  'applies the migrations to the remote database with its wrangler. What is deployed is the',
  'project as it is now, never an older build. The first deploy creates the D1 database, the KV',
  'namespace, the queues (the dead-letter queue included) and the buckets that cloudflare.config.ts',
  'names, then migrates. A project deployed before is migrated first, while its Worker still',
  'serves, so the new Worker never serves a database without its tables.',
  '',
  'HOLLWARE_PUBLIC_URL must be the public URL of the Worker. While it is a localhost URL, the',
  'workers.dev URL that cf prints is written into cloudflare.config.ts, and the Worker is deployed',
  'again with it. A URL on a domain of your own (not workers.dev) also gets a custom domain in',
  'cloudflare.config.ts (domains): Cloudflare makes its DNS record and its certificate, in a zone',
  'of the same account. Run "cf auth login" and "wrangler login" first, or set CLOUDFLARE_API_TOKEN.',
  'hollware --mode <mode> deploy reads cloudflare.config.ts and builds in that mode. With --mode, or',
  'when the config does not export one object, such as a function of the mode, deploy writes nothing',
  'in it: it stops before it uploads anything while the public URL is missing or is not --url, and',
  'names the domain to add.',
  '',
  'Options:',
  '  --url <url>  The public URL of the Worker, such as https://cms.example.com (default: the',
  '               HOLLWARE_PUBLIC_URL of cloudflare.config.ts, or the workers.dev URL)',
  '  --help       Show this help',
].join('\n')

function loginHint(result: { stdout: string; stderr: string }): string {
  return /not logged in|log ?in|authenticat|oauth|api token/i.test(
    `${result.stdout}\n${result.stderr}`,
  )
    ? ' Are cf and wrangler logged in ("cf auth login", "wrangler login"), or is CLOUDFLARE_API_TOKEN set?'
    : ''
}

export function workersDevUrlOf(stdout: string): string | undefined {
  const match = /https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.workers\.dev(?![\w.-])/i.exec(
    stripAnsi(stdout),
  )
  return match === null ? undefined : new URL(match[0]).origin
}

function isLoopback(url: string): boolean {
  const { hostname } = new URL(url)
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
}

export function customDomainOf(url: string): string | undefined {
  if (isLoopback(url)) return undefined
  const { hostname } = new URL(url)
  return /(?:^|\.)workers\.dev$/i.test(hostname) ? undefined : hostname
}

const DOMAINS_KEY = /^\s*domains\s*:/m
const WORKER_NAME = /^([ \t]*)name\s*:\s*(['"])[^'"\n]*\2,[^\n]*\n/m

function quoted(text: string): string {
  return `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

export function withCustomDomain(text: string, host: string): string {
  if (DOMAINS_KEY.test(text)) return text
  if (!WORKER_NAME.test(text)) {
    throw new CliError(
      `${CONFIG_FILE} names no worker on a line of its own. Add domains: [${quoted(host)}] to its worker.`,
    )
  }
  return text.replace(
    WORKER_NAME,
    (line, indent: string) => `${line}${indent}domains: [${quoted(host)}],\n`,
  )
}

const PUBLIC_URL_VALUE = /(HOLLWARE_PUBLIC_URL\s*:\s*bindings\.text\(\s*)(['"])[^'"\n]*\2/g

export function withPublicUrl(text: string, url: string): string {
  const found = text.match(PUBLIC_URL_VALUE)?.length ?? 0
  if (found !== 1) {
    throw new CliError(
      found === 0
        ? `${CONFIG_FILE} has no HOLLWARE_PUBLIC_URL: bindings.text('<url>') in the env of its worker. Add it, with the public URL of the Worker.`
        : `${CONFIG_FILE} sets HOLLWARE_PUBLIC_URL ${found} times: write the public URL of this deployment by hand, then deploy again.`,
    )
  }
  return text.replace(PUBLIC_URL_VALUE, (_match, key: string) => `${key}${quoted(url)}`)
}

const ONE_WORKER = /\b(?:defineConfig\s*\(|export\s+default)\s*\{/

const STRINGS_AND_COMMENTS =
  /('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/.*$/gm

export function holdsOneWorker(text: string): boolean {
  return ONE_WORKER.test(text.replace(STRINGS_AND_COMMENTS, (_match, kept?: string) => kept ?? ''))
}

function servesDomain(config: unknown, host: string): boolean {
  const routes: unknown =
    typeof config === 'object' && config !== null ? Reflect.get(config, 'routes') : undefined
  if (!Array.isArray(routes)) return false
  const items: readonly unknown[] = routes
  return items.some(
    (route) =>
      typeof route === 'object' && route !== null && Reflect.get(route, 'pattern') === host,
  )
}

export function deadLetterQueuesOf(config: unknown): string[] {
  const queues: unknown =
    typeof config === 'object' && config !== null ? Reflect.get(config, 'queues') : undefined
  const consumers: unknown =
    typeof queues === 'object' && queues !== null ? Reflect.get(queues, 'consumers') : undefined
  if (!Array.isArray(consumers)) return []
  const items: readonly unknown[] = consumers
  return items.flatMap((consumer) => {
    const queue: unknown =
      typeof consumer === 'object' && consumer !== null
        ? Reflect.get(consumer, 'dead_letter_queue')
        : undefined
    return typeof queue === 'string' && queue !== '' ? [queue] : []
  })
}

async function ensureDeadLetterQueues(io: Io, config: unknown): Promise<void> {
  for (const queue of deadLetterQueuesOf(config)) {
    if ((await io.wrangler(['queues', 'info', queue])).code === 0) continue
    const made = await io.wrangler(['queues', 'create', queue])
    if (made.code !== 0) {
      throw new CliError(
        `wrangler could not create the queue ${queue}: ${failureReason(made).replace(/\.$/, '')}.${loginHint(made)}`,
      )
    }
    io.out(`Created the queue ${queue}, where the events that failed every retry wait.`)
  }
}

async function migrateIfThere(io: Io, database: string): Promise<boolean> {
  const listed = await io.wrangler(['d1', 'migrations', 'list', database, '--remote'])
  if (listed.code !== 0) return false
  await migrate(['--remote', '--database', database], io)
  return true
}

const VITE_CONFIGS = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs']

export function buildsWithVite(cwd: string): boolean {
  return VITE_CONFIGS.some((name) => existsSync(join(cwd, name)))
}

async function build(io: Io): Promise<void> {
  if (io.vp === undefined || !buildsWithVite(io.cwd)) {
    throw new CliError(
      'the project has no vite.config.ts to build it with vp: from 3.0 on, hollware deploy uploads only the build of @cloudflare/vite-plugin. Add the vite.config.ts of a new project (npm create hollware).',
    )
  }
  const built = await io.vp(['build', ...(io.mode === undefined ? [] : ['--mode', io.mode])])
  if (built.code !== 0) {
    throw new CliError(`vp could not build the Worker: ${failureReason(built)}`)
  }
}

async function cfDeploy(io: Io): Promise<string> {
  if (io.cf === undefined) throw new CliError('this environment cannot run cf.')
  await build(io)
  const deployed = await io.cf(['deploy', '--prebuilt'])
  if (deployed.code !== 0) {
    throw new CliError(
      `cf could not deploy: ${failureReason(deployed).replace(/\.$/, '')}.${loginHint(deployed)}`,
    )
  }
  return `${deployed.stdout}\n${deployed.stderr}`
}

export async function deploy(argv: readonly string[], io: Io): Promise<number> {
  const { values } = parseFlags({
    args: [...argv],
    allowPositionals: false,
    options: { url: { type: 'string' }, help: { type: 'boolean' } },
  })
  if (values.help === true) {
    io.out(DEPLOY_USAGE)
    return 0
  }
  const project = await requireProjectConfig(io.cwd, io.mode)
  const file = project.file
  const configured = await publicUrlOf(io, undefined)
  const asked = values.url === undefined ? undefined : await publicUrlOf(io, values.url)
  const database = await resolveDatabase(io, undefined)
  const known =
    asked ?? (configured !== undefined && !isLoopback(configured) ? configured : undefined)
  const domain = known === undefined ? undefined : customDomainOf(known)
  const before = readFileSync(file, 'utf8')
  const byMode = io.mode !== undefined || !holdsOneWorker(before)
  if (byMode && (known === undefined || known !== configured)) {
    throw new CliError(
      `nothing was deployed. hollware deploy writes the public URL only in a ${CONFIG_FILE} that exports one object, and never with --mode: set HOLLWARE_PUBLIC_URL: bindings.text(${quoted(known ?? 'https://<worker>.<subdomain>.workers.dev')}) in the worker of ${io.mode === undefined ? 'this deployment' : `the mode ${io.mode}`}, then deploy again.`,
    )
  }
  const withUrl =
    known === configured ? before : withPublicUrl(before, known ?? 'https://hollware.workers.dev')
  if (known !== undefined) {
    const after = domain === undefined || byMode ? withUrl : withCustomDomain(withUrl, domain)
    if (domain !== undefined && after === withUrl && !servesDomain(project.wrangler, domain)) {
      io.out(
        byMode
          ? `hollware deploy writes no domain here, as ${CONFIG_FILE} does not export one object or --mode is set: add domains: [${quoted(domain)}] to the worker of this deployment, unless something else serves ${domain}.`
          : `${CONFIG_FILE} has domains of its own and none for ${domain}: add ${quoted(domain)} to them.`,
      )
    }
    if (after !== before) {
      writeFileSync(file, after)
      io.out(
        domain === undefined
          ? `Set HOLLWARE_PUBLIC_URL to ${known} in ${CONFIG_FILE}.`
          : `Serving the Worker at ${domain}: set HOLLWARE_PUBLIC_URL and its domain in ${CONFIG_FILE}.`,
      )
    }
  }

  const deployedBefore = configured !== undefined && !isLoopback(configured)
  const migratedFirst = deployedBefore && (await migrateIfThere(io, database))

  await ensureDeadLetterQueues(io, project.wrangler)
  io.out('Deploying with cf ...')
  const printed = await cfDeploy(io)
  const url = known ?? workersDevUrlOf(printed)
  if (url === undefined) {
    throw new CliError(
      'cf deployed the Worker but printed no workers.dev URL. Run "hollware deploy --url <the public URL of the Worker>".',
    )
  }
  if (known === undefined) {
    writeFileSync(file, withPublicUrl(readFileSync(file, 'utf8'), url))
    io.out(`Set HOLLWARE_PUBLIC_URL to ${url} in ${CONFIG_FILE}. Deploying again with it ...`)
    await cfDeploy(io)
  }

  await ensureMasterSecret(io)
  if (!migratedFirst) await migrate(['--remote', '--database', database], io)

  const [owners = []] = await query(io.wrangler, database, 'remote', ownerQuery())
  io.out(
    [
      `Hollware is live at ${url}.`,
      '',
      `  MCP    ${url}/mcp`,
      `  Admin  ${url}/admin/`,
      '',
      `Commit ${CONFIG_FILE}: it holds the public URL of the Worker.`,
      ...(owners.length === 0
        ? [
            '',
            'Next: create your site and its owner in the remote database. It prints a token for your',
            'agents and a link to set up your passkey; shape the site in the admin afterwards:',
            '  hollware init --site <key> --remote',
          ]
        : []),
    ].join('\n'),
  )
  return 0
}

export const MASTER_SECRET = 'HOLLWARE_SECRET'

export async function ensureMasterSecret(io: Io): Promise<void> {
  const listed = await io.wrangler(['secret', 'list'])
  if (listed.code !== 0) {
    throw new CliError(
      `wrangler could not list the secrets of the Worker: ${failureReason(listed)}.`,
    )
  }
  if (listed.stdout.includes(`"${MASTER_SECRET}"`)) return
  const value = Array.from(io.randomBytes(32), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  )
  const directory = io.tempDir()
  try {
    const file = join(directory, 'secrets.json')
    writeFileSync(file, JSON.stringify({ [MASTER_SECRET]: value }), { mode: 0o600 })
    const put = await io.wrangler(['secret', 'bulk', file])
    if (put.code !== 0) {
      throw new CliError(`wrangler could not set ${MASTER_SECRET}: ${failureReason(put)}.`)
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
  io.out(
    `Made ${MASTER_SECRET}, which seals the secrets Hollware makes, such as those of webhooks.`,
  )
}
