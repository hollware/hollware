import { execFileSync, spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import {
  reviewRunner,
  exportTree,
  failureMessage,
  type Job,
  parseAnswer,
  secretMaterialIn,
} from './codex.ts'

const PREVIEW_SESSION =
  'hw_pvs_eyJzIjoicGxheWdyb3VuZCIsImMiOiJjaHNfMDEiLCJnIjo0LCJvIjoiaHR0cHM6Ly9leGFtcGxlLmNvbSIsIngiOjE3NjAwMDM2MDB9.ndu2FFln9DrWIDjFzIiIjAKNT8Lj4TqeBKfjKwUwwx8'

for (const name of Object.keys(process.env)) {
  if (name.startsWith('GIT_')) delete process.env[name]
}
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
})

const made: string[] = []

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function temporary(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  made.push(dir)
  return dir
}

function repo(): { root: string; head: string } {
  const root = temporary('codex-repo-')
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim()
  git('init', '-q', '-b', 'main')
  writeFileSync(join(root, '.gitattributes'), 'hidden.ts export-ignore -diff\n')
  writeFileSync(join(root, 'hidden.ts'), 'export const hidden = 1\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'feat: one')
  const head = git('rev-parse', 'HEAD')
  writeFileSync(join(root, 'hidden.ts'), 'export const hidden = 2\n')
  git('commit', '-q', '-am', 'feat: two')
  return { root, head }
}

function fakeCodex(body: string): string {
  const bin = join(temporary('codex-bin-'), 'codex')
  writeFileSync(
    bin,
    `#!/bin/sh\nout=""\nwhile [ $# -gt 0 ]; do [ "$1" = --output-last-message ] && out="$2"; shift; done\ncat > /dev/null\n${body}\n`,
  )
  chmodSync(bin, 0o755)
  return bin
}

function job(cwd: string, head: string, env: Record<string, string | undefined>): Job {
  const prior = { findings: [], questions: [] }
  return {
    cwd,
    env,
    model: 'm',
    prompt: 'P',
    schema: '{}',
    head,
    mergeBase: head,
    deltaFrom: null,
    prior,
  }
}

const ANSWER = JSON.stringify({ summary: 'Read.', findings: [], questions: [] })

describe('the isolated Codex run', () => {
  it('knows the credentials of Hollware and of the providers, the preview session too', () => {
    expect(secretMaterialIn(`a session ${PREVIEW_SESSION}`)).toBe(true)
    expect(secretMaterialIn(JSON.stringify({ fix: `use ${PREVIEW_SESSION}` }))).toBe(true)
    expect(secretMaterialIn('hw_pvs_ is the prefix of a preview session')).toBe(false)
    expect(failureMessage('', `failed on ${PREVIEW_SESSION}`, [])).toBe(
      'Codex failed after printing what looks like a private key or a token, so its output is not shown',
    )
  })

  it('takes only an answer of the exact schema', () => {
    const objects = (node: unknown): Record<string, unknown>[] =>
      typeof node !== 'object' || node === null
        ? []
        : [...('properties' in node ? [Object(node)] : []), ...Object.values(node).flatMap(objects)]
    const schema: unknown = JSON.parse(
      readFileSync(join(import.meta.dirname, 'schema.json'), 'utf8'),
    )
    expect(
      objects(schema).map((node) => [
        node['additionalProperties'],
        node['required'],
        Object.keys(Object(node['properties'])),
      ]),
    ).toEqual([
      [false, ['summary', 'findings', 'questions'], ['summary', 'findings', 'questions']],
      [
        false,
        ['severity', 'file', 'line', 'scenario', 'fix'],
        ['severity', 'file', 'line', 'scenario', 'fix'],
      ],
      [false, ['question', 'recommendation'], ['question', 'recommendation']],
    ])
    const finding = { severity: 'high', file: 'a.ts', line: 3, scenario: 'S.', fix: 'F.' }
    expect(
      parseAnswer(JSON.stringify({ summary: 'S.', findings: [finding], questions: [] })),
    ).toEqual({
      summary: 'S.',
      findings: [finding],
      questions: [],
    })
    for (const wrong of [
      'not json',
      JSON.stringify({ summary: 'S.', findings: [], questions: [], extra: 1 }),
      JSON.stringify({
        summary: 'S.',
        findings: [{ ...finding, severity: 'blocker' }],
        questions: [],
      }),
      JSON.stringify({ summary: 'S.', findings: [{ ...finding, line: 1.5 }], questions: [] }),
      JSON.stringify({ summary: 'S.', findings: [], questions: [{ question: 'Q?' }] }),
    ]) {
      expect(() => parseAnswer(wrong)).toThrow('The reviewer answered outside the output schema')
    }
  })

  it('prints the error event of Codex, never another line of its stdout', () => {
    const event = (value: object) => JSON.stringify(value)
    const stdout = [
      event({ type: 'item.completed', item: { text: 'private tool output' } }),
      '{"type":"item.completed","item":{"text":"cut',
      event({ type: 'error', message: 'stream disconnected' }),
    ].join('\n')
    expect(failureMessage(stdout, 'warn\n', [])).toBe('Codex gave no verdict: stream disconnected')
    expect(failureMessage('{"type":"item.completed","text":"private', 'a\nb\n', ['b'])).toBe(
      'Codex gave no verdict: a <redacted>',
    )
  })

  it('exports the commit asked for from git objects, a file marked export-ignore too', () => {
    const { root, head } = repo()
    const scratch = temporary('codex-export-')
    const dir = exportTree(root, head, scratch)
    expect(readFileSync(join(dir, 'hidden.ts'), 'utf8')).toBe('export const hidden = 1\n')
  })

  it('runs Codex in a home of its own, with no variable it was not given, and removes its scratch', () => {
    const { root, head } = repo()
    const seen = temporary('codex-seen-')
    const bin = fakeCodex(
      `env > ${seen}/env\ncp "$CODEX_HOME/config.toml" ${seen}/config\nls .codex-review > ${seen}/inputs\nprintf '%s' '${ANSWER}' > "$out"`,
    )
    const scratch = temporary('codex-tmp-')
    const before = process.env['TMPDIR']
    process.env['TMPDIR'] = scratch
    try {
      const env = {
        PATH: process.env['PATH'],
        HOLLWARE_CODEX_BIN: bin,
        CODEX_API_KEY: 'k',
        SECRET: 's',
      }
      expect(reviewRunner(job(root, head, env))).toBe(ANSWER)
    } finally {
      if (before === undefined) delete process.env['TMPDIR']
      else process.env['TMPDIR'] = before
    }
    expect(readFileSync(join(seen, 'env'), 'utf8')).not.toContain('SECRET=')
    expect(readFileSync(join(seen, 'config'), 'utf8')).toContain('web_search = "disabled"\n')
    expect(readFileSync(join(seen, 'inputs'), 'utf8')).toBe('change.diff\nprior.json\n')
    expect(readdirSync(scratch)).toEqual([])
    const missing = { HOLLWARE_CODEX_BIN: join(seen, 'none'), CODEX_API_KEY: 'k' }
    expect(() => reviewRunner(job(root, head, missing))).toThrow('no codex binary on PATH')
    const failed = fakeCodex(`printf '%s' '${ANSWER}' > "$out"\necho 'rate limited' >&2\nexit 3`)
    const env = { PATH: process.env['PATH'], HOLLWARE_CODEX_BIN: failed, CODEX_API_KEY: 'k' }
    expect(() => reviewRunner(job(root, head, env))).toThrow('Codex gave no verdict: rate limited')
    const unauthenticated = { HOLLWARE_CODEX_BIN: bin, HOME: seen }
    expect(() => reviewRunner(job(root, head, unauthenticated))).toThrow('Codex has no credential')
  })

  it('removes its scratch, credentials included, when the hook is stopped by SIGTERM', async () => {
    const { root, head } = repo()
    const seen = temporary('codex-seen-')
    const bin = fakeCodex(`touch ${seen}/started\nsleep 2\nexit 1`)
    const scratch = temporary('codex-tmp-')
    const env = { PATH: process.env['PATH'], HOLLWARE_CODEX_BIN: bin, CODEX_API_KEY: 'k' }
    const file = join(temporary('codex-script-'), 'run.ts')
    writeFileSync(
      file,
      `import { reviewRunner } from ${JSON.stringify(join(import.meta.dirname, 'codex.ts'))}\nreviewRunner(${JSON.stringify(job(root, head, env))})\n`,
    )
    const child = spawn('node', [file], { env: { ...process.env, TMPDIR: scratch } })
    const exited = new Promise((done) => child.on('exit', done))
    while (!existsSync(join(seen, 'started'))) await new Promise((wait) => setTimeout(wait, 20))
    expect(readdirSync(scratch)).toHaveLength(1)
    child.kill('SIGTERM')
    await exited
    expect(readdirSync(scratch)).toEqual([])
  })
})

describe('the Claude review', () => {
  it('reads the isolated inputs with only file tools and requires a verdict from the named model', () => {
    const { root, head } = repo()
    const dir = temporary('review-bin-')
    const bin = join(dir, 'claude')
    const model = 'claude-opus-5-5'
    const run = () =>
      reviewRunner({
        ...job(root, head, { PATH: dir + ':' + process.env['PATH'], CODEX_API_KEY: 'unused' }),
        model,
      })
    const response = (fields: object) => {
      writeFileSync(
        bin,
        `#!/bin/sh
test -f .codex-review/change.diff && test -z "$CODEX_API_KEY" || exit 1
printf '%s' "$*" > '${dir}/args'
printf '%s' '${JSON.stringify({ is_error: false, structured_output: JSON.parse(ANSWER), modelUsage: { [model]: {} }, ...fields })}'
`,
      )
      chmodSync(bin, 0o755)
    }
    response({})
    expect(run()).toBe(ANSWER)
    expect(readFileSync(join(dir, 'args'), 'utf8')).toBe(
      '-p --model claude-opus-5-5 --restricted --safe-mode --strict-mcp-config --no-session-persistence --tools Read Grep Glob --allowedTools Read Grep Glob --output-format json --json-schema {}',
    )
    for (const invalid of [
      { is_error: true },
      { modelUsage: { other: {} } },
      { structured_output: null },
    ]) {
      response(invalid)
      expect(run).toThrow('Claude gave no structured verdict')
    }
    writeFileSync(bin, "#!/bin/sh\nprintf 'private output'\n")
    expect(run).toThrow(/^Claude returned invalid JSON$/)
    writeFileSync(
      bin,
      '#!/bin/sh\nprintf \'%s\\n\' "warming up" "API key sk-ant-secret is not valid" >&2\nexit 1\n',
    )
    expect(() =>
      reviewRunner({
        ...job(root, head, {
          PATH: dir + ':' + process.env['PATH'],
          ANTHROPIC_API_KEY: 'sk-ant-secret',
        }),
        model,
      }),
    ).toThrow(
      /^Claude review failed \(1\)\. Check claude auth status and the installed CLI version\. Claude gave no verdict: warming up API key <redacted> is not valid$/,
    )
    rmSync(bin)
    expect(() => reviewRunner({ ...job(root, head, { PATH: dir }), model })).toThrow(
      'Claude review failed (ENOENT)',
    )
  })
})
