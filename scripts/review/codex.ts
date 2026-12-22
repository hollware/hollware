import { execFileSync, spawnSync } from 'node:child_process'
import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { constants as os, homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve, sep } from 'node:path'

export const DEFAULT_MODEL = 'gpt-6.3-astra'

type Env = Readonly<Record<string, string | undefined>>

export interface Finding {
  readonly severity: 'critical' | 'high' | 'medium' | 'low'
  readonly file: string
  readonly line: number
  readonly scenario: string
  readonly fix: string
}

export interface Answer {
  readonly summary: string
  readonly findings: readonly Finding[]
  readonly questions: readonly { readonly question: string; readonly recommendation: string }[]
}

export interface Job {
  readonly cwd: string
  readonly env: Env
  readonly model: string
  readonly prompt: string
  readonly schema: string
  readonly head: string
  readonly mergeBase: string
  readonly deltaFrom: string | null
  readonly prior: Pick<Answer, 'findings' | 'questions'>
}

const CHILD_ENV = 'PATH HOME USER LOGNAME SHELL LANG LC_ALL TERM TMPDIR SSL_CERT_FILE'.split(' ')
const PROXY_ENV = ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'CODEX_API_KEY']

const DISABLED_FEATURES =
  'apps plugins remote_plugin browser_use browser_use_external in_app_browser computer_use image_generation hooks'

const SECRET_MATERIAL = [
  /-----(BEGIN|END) [A-Z ]*PRIVATE KEY-----/,
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /(?<![A-Za-z])sk-[A-Za-z0-9_-]{20,}/,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /hw_(pat|read|agt|pvt)_[0-9a-hjkmnp-tv-z]{52}/,
  /hw_(inv|ses)_[A-Za-z0-9_-]{43}/,
  /hw_pvs_[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/,
]

const SHAPES: Record<string, Record<string, (value: unknown) => boolean>> = {
  answer: {
    summary: (value) => typeof value === 'string',
    findings: (value) => Array.isArray(value) && value.every((item) => fits(item, 'finding')),
    questions: (value) => Array.isArray(value) && value.every((item) => fits(item, 'question')),
  },
  finding: {
    severity: (value) => ['critical', 'high', 'medium', 'low'].some((known) => known === value),
    file: (value) => typeof value === 'string',
    line: (value) => Number.isInteger(value),
    scenario: (value) => typeof value === 'string',
    fix: (value) => typeof value === 'string',
  },
  question: {
    question: (value) => typeof value === 'string',
    recommendation: (value) => typeof value === 'string',
  },
}

function fits(value: unknown, shape: string): boolean {
  const fields = Object.entries(SHAPES[shape] ?? {})
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.keys(value).length === fields.length &&
    fields.every(
      ([key, check]) => key in value && check(Object.getOwnPropertyDescriptor(value, key)?.value),
    )
  )
}

export function parseAnswer(text: string): Answer {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = null
  }
  if (!fits(parsed, 'answer')) throw new Error('The reviewer answered outside the output schema')
  return parsed as Answer
}

export function isBlocking(finding: Finding): boolean {
  return finding.severity === 'critical' || finding.severity === 'high'
}

export function secretMaterialIn(text: string): boolean {
  const unescaped = text.replace(/\\+(?:u[0-9a-fA-F]{4}|[nrtbf"'/\\])/g, ' ')
  return SECRET_MATERIAL.some((pattern) => pattern.test(text) || pattern.test(unescaped))
}

function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function codexBin(env: Env): string | null {
  const named = env['HOLLWARE_CODEX_BIN']?.trim() || 'codex'
  const candidates = named.includes(sep)
    ? [resolve(named)]
    : (env['PATH'] ?? '').split(delimiter).map((dir) => join(dir, named))
  return candidates.find((file) => file.startsWith(sep) && isExecutable(file)) ?? null
}

function codexConfig(executables: readonly string[]): string {
  return `default_permissions = "review"
approval_policy = "never"
project_doc_max_bytes = 0
web_search = "disabled"
developer_instructions = "When spawning specialists, always pass fork_turns: \\"none\\" and reasoning_effort: \\"xhigh\\". Never fork the history."

[skills]
include_instructions = false

[features]
memories = false
multi_agent = true
${DISABLED_FEATURES.split(' ')
  .map((feature) => `${feature} = false\n`)
  .join('')}
[permissions.review.filesystem]
":minimal" = "read"
${executables.map((file) => `${JSON.stringify(file)} = "read"\n`).join('')}
[permissions.review.filesystem.":workspace_roots"]
"." = "read"

[agents]
max_threads = 8
default_subagent_reasoning_effort = "xhigh"
`
}

function strings(value: unknown): string[] {
  if (typeof value === 'string') return value.length >= 12 ? [value] : []
  return typeof value === 'object' && value !== null ? Object.values(value).flatMap(strings) : []
}

function redact(text: string, hide: readonly string[]): string {
  return [...hide]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .reduce((clean, secret) => clean.split(secret).join('<redacted>'), text)
}

function git(cwd: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env): void {
  const run = spawnSync('git', args, { cwd, env, encoding: 'utf8' })
  if (run.status !== 0) throw new Error(`git ${args[0]} failed: ${run.stderr}`)
}

export function exportTree(cwd: string, commit: string, scratch: string): string {
  const dir = join(scratch, 'tree')
  const index = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') }
  git(cwd, ['read-tree', commit], index)
  git(cwd, ['checkout-index', '--all', `--prefix=${dir}${sep}`], index)
  const clean = Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
  git(dir, ['init', '--quiet'], Object.fromEntries(clean))
  return dir
}

export function failureMessage(
  stdout: string,
  stderr: string,
  hide: readonly string[],
  tool = 'Codex',
): string {
  const errors = stdout.split('\n').flatMap((line) => {
    try {
      const event: unknown = JSON.parse(line)
      const message: unknown = Object(event).message
      return Object(event).type === 'error' && typeof message === 'string' ? [message] : []
    } catch {
      return []
    }
  })
  const tail = redact(errors.at(-1) ?? stderr.trim().split('\n').slice(-5).join(' '), hide)
  return secretMaterialIn(tail)
    ? `${tool} failed after printing what looks like a private key or a token, so its output is not shown`
    : `${tool} gave no verdict: ${tail.slice(0, 600)}`
}

export function withScratch<T>(work: (scratch: string) => T): T {
  const scratch = mkdtempSync(join(tmpdir(), 'hollware-review-'))
  const stop = (signal: NodeJS.Signals) => {
    rmSync(scratch, { recursive: true, force: true })
    process.exit(128 + os.signals[signal])
  }
  process.once('SIGINT', stop).once('SIGTERM', stop)
  try {
    return work(scratch)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
    setImmediate(() => process.off('SIGINT', stop).off('SIGTERM', stop))
  }
}

function runCodex(job: Job, workdir: string, scratch: string): string {
  const bin = codexBin(job.env)
  if (bin === null) {
    throw new Error('no codex binary on PATH: npm i -g @openai/codex, or set HOLLWARE_CODEX_BIN')
  }
  const auth = join(
    job.env['CODEX_HOME'] || join(job.env['HOME'] || homedir(), '.codex'),
    'auth.json',
  )
  if (!job.env['CODEX_API_KEY']?.trim() && !existsSync(auth)) {
    throw new Error('Codex has no credential: run codex login, or set CODEX_API_KEY')
  }
  const home = join(scratch, 'home')
  mkdirSync(home, { mode: 0o700 })
  const real = realpathSync(bin)
  const sidecar = join(dirname(real), 'codex-code-mode-host')
  const readable = isExecutable(sidecar) ? [real, sidecar] : [real]
  writeFileSync(join(home, 'config.toml'), codexConfig(readable))
  const hide = [realpathSync(scratch), scratch, job.env['CODEX_API_KEY']?.trim() ?? '']
  if (existsSync(auth)) {
    copyFileSync(auth, join(home, 'auth.json'))
    chmodSync(join(home, 'auth.json'), 0o600)
    hide.push(...strings(JSON.parse(readFileSync(auth, 'utf8'))))
  }
  const out = join(scratch, 'answer.json')
  const schema = join(scratch, 'schema.json')
  writeFileSync(schema, job.schema)
  const kept = [...CHILD_ENV, ...PROXY_ENV]
  const env = Object.fromEntries([...kept.map((key) => [key, job.env[key]]), ['CODEX_HOME', home]])
  const args = ['exec', '--ignore-rules', '--config', 'model_reasoning_effort=medium']
  const files = ['--output-schema', schema, '--output-last-message', out]
  const run = spawnSync(
    bin,
    [...args, '--model', job.model, ...files, '--json', '--cd', workdir, '-'],
    {
      cwd: workdir,
      env,
      input: job.prompt,
      encoding: 'utf8',
      timeout: 30 * 60 * 1000,
      killSignal: 'SIGKILL',
      maxBuffer: 512 * 1024 * 1024,
    },
  )
  if (run.status !== 0 || !existsSync(out)) {
    const stderr = `${run.stderr ?? ''}\n${run.error?.message ?? ''}`
    throw new Error(failureMessage(run.stdout ?? '', stderr, hide))
  }
  return redact(readFileSync(out, 'utf8'), hide)
}

function runClaude(job: Job, workdir: string, scratch: string): string {
  const env = Object.fromEntries(
    [...CHILD_ENV, 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'ANTHROPIC_API_KEY'].map((key) => [
      key,
      job.env[key],
    ]),
  )
  const tools = ['Read', 'Grep', 'Glob']
  const run = spawnSync(
    'claude',
    [
      '-p',
      '--model',
      job.model,
      '--restricted',
      '--safe-mode',
      '--strict-mcp-config',
      '--no-session-persistence',
      '--tools',
      ...tools,
      '--allowedTools',
      ...tools,
      '--output-format',
      'json',
      '--json-schema',
      job.schema,
    ],
    {
      cwd: workdir,
      env,
      input: job.prompt,
      encoding: 'utf8',
      timeout: 30 * 60 * 1000,
      killSignal: 'SIGKILL',
      maxBuffer: 512 * 1024 * 1024,
    },
  )
  if (run.status !== 0) {
    const hide = [realpathSync(scratch), scratch, job.env['ANTHROPIC_API_KEY']?.trim() ?? '']
    const said = run.stderr?.trim() ? ` ${failureMessage('', run.stderr, hide, 'Claude')}` : ''
    throw new Error(
      `Claude review failed (${(run.error as NodeJS.ErrnoException | undefined)?.code ?? run.signal ?? run.status}). Check claude auth status and the installed CLI version.${said}`,
    )
  }
  let response: {
    is_error?: boolean
    structured_output?: unknown
    modelUsage?: Record<string, unknown>
  }
  try {
    response = JSON.parse(run.stdout)
  } catch {
    throw new Error('Claude returned invalid JSON')
  }
  if (
    response?.is_error !== false ||
    !response.structured_output ||
    !Object.hasOwn(response.modelUsage ?? {}, job.model)
  )
    throw new Error('Claude gave no structured verdict from the requested model')
  return redact(JSON.stringify(response.structured_output), [
    realpathSync(scratch),
    scratch,
    job.env['ANTHROPIC_API_KEY'] ?? '',
  ])
}

export function reviewRunner(job: Job): string {
  return withScratch((scratch) => {
    const workdir = exportTree(job.cwd, job.head, scratch)
    const inputs = join(workdir, '.codex-review')
    mkdirSync(inputs)
    const diff = (from: string) =>
      execFileSync('git', ['diff', '--no-color', '--no-ext-diff', from, job.head], {
        stdio: 'pipe',
        cwd: job.cwd,
        encoding: 'utf8',
        maxBuffer: 512 * 1024 * 1024,
      })
    writeFileSync(join(inputs, 'change.diff'), diff(job.mergeBase))
    if (job.deltaFrom !== null) writeFileSync(join(inputs, 'delta.diff'), diff(job.deltaFrom))
    writeFileSync(join(inputs, 'prior.json'), `${JSON.stringify(job.prior, null, 2)}\n`)
    return job.model.startsWith('claude-')
      ? runClaude(job, workdir, scratch)
      : runCodex(job, workdir, scratch)
  })
}
