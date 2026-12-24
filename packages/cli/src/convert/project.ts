import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CliError } from '../errors.ts'

export const TOOLS: Readonly<Record<string, string>> = {
  '@cloudflare/vite-plugin': '2.2.2',
  '@cloudflare/vitest-plugin': '1.13.2',
  cf: '1.3.0',
  typescript: '7.1.2',
  vite: 'npm:@voidzero-dev/vite-plus-core@8.4.4001',
  'vite-plus': '1.11.1',
  vitest: '5.1.2',
  wrangler: '4.176.2',
}

const SCRIPTS: Readonly<Record<string, { readonly from: string; readonly to?: string }>> = {
  types: { from: 'wrangler types', to: 'cf workers types' },
  check: { from: 'vp check', to: 'cf workers types && vp check' },
  'types:check': { from: 'wrangler types --check' },
}

const OLD_TYPES = 'worker-configuration.d.ts'
const TYPES = '.cloudflare/types/index.d.ts'
const STATE = '.cloudflare/'

const ENV_TYPES = `declare namespace Cloudflare {
  interface Env {
    SITES: DurableObjectNamespace<import('./worker.ts').SiteStore>
  }
}
`

type Json = Record<string, unknown>

export interface ProjectFile {
  readonly path: string
  readonly content: string | undefined
  readonly summary: string
}

export interface ProjectPlan {
  readonly files: readonly ProjectFile[]
  readonly steps: readonly string[]
}

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exact(spec: string): { readonly source: string; readonly parts: number[] } | undefined {
  const match = /^(npm:.+@)?(\d+)\.(\d+)\.(\d+)$/.exec(spec)
  if (match === null) return undefined
  return { source: match[1] ?? '', parts: match.slice(2).map(Number) }
}

function isOlder(mine: readonly number[], theirs: readonly number[]): boolean {
  const at = mine.findIndex((part, index) => part !== theirs[index])
  return at !== -1 && (mine[at] ?? 0) < (theirs[at] ?? 0)
}

function manifest(text: string, steps: string[]): ProjectFile | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new CliError(`package.json is not valid JSON: ${reason}`)
  }
  if (!isRecord(value)) throw new CliError('package.json holds no object.')
  const changed: string[] = []
  const elsewhere: string[] = []
  const groups = [value['dependencies'], value['devDependencies']].filter(isRecord)
  for (const [name, wanted] of Object.entries(TOOLS)) {
    const group = groups.find((one) => typeof one[name] === 'string')
    if (group === undefined) continue
    const mine = exact(String(group[name]))
    const theirs = exact(wanted)
    if (mine === undefined || theirs === undefined || mine.source !== theirs.source) {
      if (name !== 'vite') elsewhere.push(`${name} ${wanted}`)
    } else if (isOlder(mine.parts, theirs.parts)) {
      group[name] = wanted
      changed.push(`${name} ${wanted}`)
    }
  }
  if (!groups.some((one) => typeof one['cf'] === 'string')) {
    const dev = isRecord(value['devDependencies']) ? value['devDependencies'] : {}
    value['devDependencies'] = Object.fromEntries(
      Object.entries({ ...dev, cf: TOOLS['cf'] }).toSorted(([a], [b]) => (a < b ? -1 : 1)),
    )
    changed.push(`cf ${TOOLS['cf']}`)
  }
  const scripts = value['scripts']
  if (isRecord(scripts)) {
    for (const [name, { from, to }] of Object.entries(SCRIPTS)) {
      const script = scripts[name]
      if (script === from) {
        if (to === undefined) delete scripts[name]
        else scripts[name] = to
        changed.push(to === undefined ? `no script ${name}` : `the script ${name}`)
      }
    }
    for (const [name, script] of Object.entries(scripts)) {
      if (typeof script === 'string' && /\bwrangler (types|deploy|dev)\b/.test(script)) {
        steps.push(
          `  - package.json: the script "${name}" runs "${script}", which reads a Wrangler config:`,
          '    use "cf workers types", "vp build" and "cf deploy --prebuilt", or "vp dev".',
        )
      }
    }
  }
  if (elsewhere.length > 0) {
    steps.push(
      `  - the versions package.json does not pin itself, at least: ${elsewhere.join(', ')}.`,
    )
  }
  if (changed.length === 0) return undefined
  const indent = /^\{\r?\n([ \t]+)/.exec(text)?.[1] ?? 2
  return {
    path: 'package.json',
    content: `${JSON.stringify(value, null, indent)}\n`,
    summary: changed.join(', '),
  }
}

function viteSteps(text: string): string[] {
  const steps: string[] = []
  if (/\bvars\s*:/.test(text)) {
    steps.push(
      '  - vite.config.ts: the config of cloudflare() sets the env of the Worker, not vars:',
      '      config: command === "serve" ? (config) => ({ ...config, worker: { ...config.worker, env: {',
      "        HOLLWARE_SECRET: { type: 'text', value: LOCAL_SECRET },",
      '        ...config.worker.env,',
      "        HOLLWARE_PUBLIC_URL: { type: 'text', value: LOCAL_URL },",
      '      } } }) : undefined',
    )
  }
  if (!/\bhollware\(\)/.test(text)) {
    steps.push(
      "  - vite.config.ts: import { hollware } from 'hollware/vite', set root: import.meta.dirname, and",
      '    put hollware() after cloudflare() in plugins, in place of hollwareChunks(), of the aliases of',
      '    @modelcontextprotocol/server/_shims and @opentelemetry/api, and of build.rolldownOptions.',
    )
  }
  if (text.includes(OLD_TYPES)) {
    steps.push(`  - vite.config.ts: ignore .cloudflare/** instead of ${OLD_TYPES}.`)
  }
  return steps
}

export function planProject(cwd: string): ProjectPlan {
  const read = (path: string): string | undefined => {
    const file = join(cwd, path)
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined
  }
  const files: ProjectFile[] = []
  const steps: string[] = []

  const packageJson = read('package.json')
  const taken = packageJson === undefined ? undefined : manifest(packageJson, steps)
  if (taken !== undefined) files.push(taken)

  const tsconfig = read('tsconfig.json')
  if (tsconfig?.includes(OLD_TYPES) === true) {
    files.push({
      path: 'tsconfig.json',
      content: tsconfig.replaceAll(OLD_TYPES, TYPES),
      summary: `${TYPES} instead of ${OLD_TYPES}`,
    })
    if (read(OLD_TYPES)?.includes('Generated by Wrangler') === true) {
      files.push({ path: OLD_TYPES, content: undefined, summary: 'removed' })
    }
  } else if (tsconfig !== undefined && !tsconfig.includes(TYPES)) {
    steps.push(`  - tsconfig.json: add "./${TYPES}", which cf workers types writes, to types.`)
  }

  const exportsStore = /export\s*\{[^}]*\bSiteStore\b/.test(read('src/worker.ts') ?? '')
  if (exportsStore && read('src/env.d.ts') === undefined) {
    files.push({ path: 'src/env.d.ts', content: ENV_TYPES, summary: 'the type of SITES' })
  }

  const ignored = read('.gitignore') ?? ''
  if (!/^\/?\.cloudflare\/?\s*$/m.test(ignored)) {
    const lines = ignored === '' || ignored.endsWith('\n') ? ignored : `${ignored}\n`
    const after = '.wrangler/\n'
    const content = lines.includes(after)
      ? lines.replace(after, `${after}${STATE}\n`)
      : `${lines}${STATE}\n`
    files.push({ path: '.gitignore', content, summary: STATE })
  }

  const vite = read('vite.config.ts')
  if (vite !== undefined) steps.push(...viteSteps(vite))
  if (read('vitest.config.ts')?.includes('wrangler.jsonc') === true) {
    steps.push(
      '  - vitest.config.ts: cloudflareTest() takes config: true instead of wrangler, and',
      "    readD1Migrations() the migrationsDir 'node_modules/@hollware/server/migrations'.",
    )
  }
  return { files, steps }
}

export function writeProject(cwd: string, plan: ProjectPlan): void {
  for (const { path, content } of plan.files) {
    const file = join(cwd, path)
    if (content === undefined) {
      rmSync(file)
      continue
    }
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
  }
}
