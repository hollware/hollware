import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  type Answer,
  reviewRunner,
  DEFAULT_MODEL,
  type Finding,
  isBlocking,
  type Job,
  parseAnswer,
  secretMaterialIn,
} from './review/codex.ts'

type Env = Readonly<Record<string, string | undefined>>

export const PROMPT_FILE = 'scripts/review/prompt.md'
export const SCHEMA_FILE = 'scripts/review/schema.json'
export const MAIN = 'refs/remotes/origin/main'
export const MAX_ROUNDS = 4

const WAIVE =
  'A person who accepts the push without this review sets HOLLWARE_REVIEW_WAIVE="<reason>".'

export interface Target {
  readonly commit: string
  readonly branch: string | null
}

export interface Deps {
  readonly runner: (job: Job) => string
  readonly prBase: (cwd: string, branch: string) => string | null
  readonly now: () => Date
}

export interface ReviewRecord extends Answer {
  readonly tree: string
  readonly head: string
  readonly branch: string | null
  readonly base: string
  readonly mergeBase: string
  readonly diffHash: string
  readonly round: number
  readonly model: string
  readonly at: string
}

export type Verdict = { readonly ok: boolean; readonly text: string }

function git(cwd: string, ...args: string[]): string {
  const options = { cwd, encoding: 'utf8', stdio: 'pipe', maxBuffer: 512 * 1024 * 1024 } as const
  return execFileSync('git', args, options).trim()
}

function succeeds(cwd: string, ...args: string[]): boolean {
  return spawnSync('git', args, { cwd, stdio: 'ignore' }).status === 0
}

export function samePrBase(listing: string): string | null {
  const prs: { baseRefName?: unknown; isCrossRepository?: unknown }[] = JSON.parse(listing)
  const own = Array.isArray(prs) ? prs.filter((pr) => pr?.isCrossRepository === false) : []
  const base = own.length === 1 ? own[0]?.baseRefName : null
  return typeof base === 'string' && base !== '' ? base : null
}

export function ghPrBase(cwd: string, branch: string): string | null {
  const env = Object.entries(process.env).filter(([key]) => !['GH_REPO', 'GH_HOST'].includes(key))
  const args = `pr list --state open --limit 100 --json baseRefName,isCrossRepository --head`
  const run = spawnSync('gh', [...args.split(' '), branch], {
    cwd,
    encoding: 'utf8',
    env: { ...Object.fromEntries(env), GH_PROMPT_DISABLED: '1' },
  })
  try {
    return run.status === 0 ? samePrBase(run.stdout) : null
  } catch {
    return null
  }
}

function defaultBase(cwd: string, deps: Pick<Deps, 'prBase'>, branch: string | null): string {
  if (branch === null) return MAIN
  if (branch === 'main' || branch === 'release') return `refs/remotes/origin/${branch}`
  const base = deps.prBase(cwd, branch)
  return base === null ? MAIN : `refs/remotes/origin/${base}`
}

export function baseOf(cwd: string, env: Env, deps: Pick<Deps, 'prBase'>, target: Target): string {
  const ref = env['HOLLWARE_REVIEW_BASE']?.trim() || defaultBase(cwd, deps, target.branch)
  if (!succeeds(cwd, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`)) {
    throw new Error(
      `the base ${ref} is no commit here: git fetch origin, or set HOLLWARE_REVIEW_BASE`,
    )
  }
  return ref
}

export function reviewDir(cwd: string): string {
  return join(resolve(cwd, git(cwd, 'rev-parse', '--git-common-dir')), 'hollware-review')
}

function recordFile(dir: string, tree: string, mergeBase: string): string {
  return join(dir, `${tree}-${mergeBase}.json`)
}

function readRecord(file: string): ReviewRecord | null {
  try {
    const record: ReviewRecord = JSON.parse(readFileSync(file, 'utf8'))
    const { summary, findings, questions } = record
    parseAnswer(JSON.stringify({ summary, findings, questions }))
    const named = file.endsWith(`${record.tree}-${record.mergeBase}.json`)
    return named && typeof record.head === 'string' && Number.isInteger(record.round)
      ? record
      : null
  } catch {
    return null
  }
}

function writeRecord(dir: string, record: ReviewRecord): void {
  mkdirSync(dir, { recursive: true })
  const file = recordFile(dir, record.tree, record.mergeBase)
  const temporary = `${file}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`)
  renameSync(temporary, file)
}

function allRecords(dir: string): ReviewRecord[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => /^[0-9a-f]+-[0-9a-f]+\.json$/.test(name))
    .flatMap((name) => readRecord(join(dir, name)) ?? [])
    .sort((a, b) => b.at.localeCompare(a.at))
}

function fileAt(cwd: string, commit: string, path: string): string | null {
  return succeeds(cwd, 'cat-file', '-e', `${commit}:${path}`)
    ? git(cwd, 'show', `${commit}:${path}`)
    : null
}

export function blocks(record: Answer): boolean {
  return record.findings.some(isBlocking) || record.questions.length > 0
}

function reviewed(
  cwd: string,
  env: Env,
  deps: Deps,
  target: Target,
  base: string,
  mergeBase: string,
): { record: ReviewRecord; how: string } {
  const model = env['HOLLWARE_REVIEW_MODEL']?.trim() || DEFAULT_MODEL
  const dir =
    model === DEFAULT_MODEL
      ? reviewDir(cwd)
      : join(reviewDir(cwd), createHash('sha256').update(model).digest('hex'))
  const tree = git(cwd, 'rev-parse', `${target.commit}^{tree}`)
  const cached = readRecord(recordFile(dir, tree, mergeBase))
  const at = deps.now().toISOString()
  if (cached?.model === model) {
    const record = { ...cached, head: target.commit, branch: target.branch, at }
    writeRecord(dir, record)
    return { record, how: 'the verdict kept for this tree' }
  }
  const diff = git(
    cwd,
    'diff',
    '--full-index',
    '--binary',
    '--no-ext-diff',
    '--no-renames',
    mergeBase,
    target.commit,
  )
  const diffHash = createHash('sha256').update(diff).digest('hex')
  const records = allRecords(dir)
  const fields = { tree, head: target.commit, branch: target.branch, base, mergeBase, diffHash }
  const same = records.find((record) => record.model === model && record.diffHash === diffHash)
  if (same !== undefined) {
    const record = { ...same, ...fields, at }
    writeRecord(dir, record)
    return { record, how: 'the verdict of the same diff' }
  }
  const previous = records.find(
    (record) =>
      target.branch !== null &&
      record.branch === target.branch &&
      record.head !== target.commit &&
      !succeeds(cwd, 'merge-base', '--is-ancestor', record.head, mergeBase) &&
      succeeds(cwd, 'merge-base', '--is-ancestor', record.head, target.commit),
  )
  const limit = Math.max(1, Math.trunc(Number(env['HOLLWARE_REVIEW_MAX_ROUNDS']) || MAX_ROUNDS))
  if (previous !== undefined && blocks(previous) && previous.round >= limit) {
    return { record: previous, how: `round ${previous.round} of ${limit}: no round is left` }
  }
  const round = previous !== undefined && blocks(previous) ? previous.round + 1 : 1
  const fromBase = [fileAt(cwd, mergeBase, PROMPT_FILE), fileAt(cwd, mergeBase, SCHEMA_FILE)]
  const [template, schema] = fromBase.every((text) => text !== null)
    ? fromBase
    : [fileAt(cwd, target.commit, PROMPT_FILE), fileAt(cwd, target.commit, SCHEMA_FILE)]
  if (template === null || schema === null) {
    throw new Error(`neither the base nor the commit holds ${PROMPT_FILE} and ${SCHEMA_FILE}`)
  }
  const values: Record<string, string> = {
    base,
    round: String(round),
    maxRounds: String(limit),
    finalRound:
      round >= limit
        ? ' It is the final round: rate `critical` or `high` only a demonstrated correctness, security or data-loss defect; a person decides on what you rate so.'
        : '',
  }
  const text = deps.runner({
    cwd,
    env,
    model,
    prompt: template.replace(/\{\{(\w+)\}\}/g, (whole, name: string) => values[name] ?? whole),
    schema,
    head: target.commit,
    mergeBase,
    deltaFrom: previous?.head ?? null,
    prior: { findings: previous?.findings ?? [], questions: previous?.questions ?? [] },
  })
  const answer = parseAnswer(text)
  if (secretMaterialIn(JSON.stringify(answer))) {
    throw new Error('the review holds what looks like a private key or a token, so it is not kept')
  }
  const record = { ...answer, ...fields, round, model, at: deps.now().toISOString() }
  writeRecord(dir, record)
  return {
    record,
    how: `round ${round} of ${limit}, ${model}${fromBase.every((t) => t !== null) ? '' : ', with the prompt and schema of the commit, as the base has none'}`,
  }
}

function line(finding: Finding): string {
  return `review: ${isBlocking(finding) ? 'BLOCKS' : 'note'} [${finding.severity}] ${finding.file}:${finding.line}: ${finding.scenario} Fix: ${finding.fix}`
}

export function review(cwd: string, env: Env, target: Target, deps: Deps = DEPS): Verdict {
  const name = target.branch ?? target.commit.slice(0, 12)
  const waiver = env['HOLLWARE_REVIEW_WAIVE']?.trim()
  if (waiver)
    return { ok: true, text: `review: ${name} waived by HOLLWARE_REVIEW_WAIVE: ${waiver}` }
  try {
    const base = baseOf(cwd, env, deps, target)
    const mergeBase = git(cwd, 'merge-base', base, target.commit)
    if (mergeBase === target.commit) {
      return { ok: true, text: `review: ${name} adds nothing to ${base}` }
    }
    const { record, how } = reviewed(cwd, env, deps, target, base, mergeBase)
    const text = [
      `review: ${name} against ${base}, ${how}.`,
      `review: ${record.summary}`,
      ...record.findings.map(line),
      ...record.questions.map(
        (entry) =>
          `review: for a person: ${entry.question} Recommendation: ${entry.recommendation}`,
      ),
    ].join('\n')
    return blocks(record)
      ? {
          ok: false,
          text: `${text}\nreview: fix the blockers and commit, or answer the questions.\n${WAIVE}`,
        }
      : { ok: true, text }
  } catch (error) {
    return {
      ok: false,
      text: `review: no verdict for ${name}: ${error instanceof Error ? error.message : String(error)}\n${WAIVE}`,
    }
  }
}

export const DEPS: Deps = { runner: reviewRunner, prBase: ghPrBase, now: () => new Date() }

export interface PushedRef {
  readonly localSha: string
  readonly remoteRef: string
}

export function reviewPushed(
  cwd: string,
  refs: readonly PushedRef[],
  env: Env = process.env,
  deps: Deps = DEPS,
): boolean {
  return refs.every((ref) => {
    const branch = /^refs\/heads\/(.+)$/.exec(ref.remoteRef)?.[1] ?? null
    const verdict = review(cwd, env, { commit: ref.localSha, branch }, deps)
    console.error(verdict.text)
    return verdict.ok
  })
}

export function headRef(cwd: string): PushedRef {
  const branch = spawnSync('git', ['symbolic-ref', '--quiet', 'HEAD'], { cwd, encoding: 'utf8' })
  return {
    localSha: git(cwd, 'rev-parse', 'HEAD'),
    remoteRef: branch.stdout.trim() || 'HEAD',
  }
}

export function main(cwd: string, env: Env, deps: Deps = DEPS): number {
  return reviewPushed(cwd, [headRef(cwd)], env, deps) ? 0 : 1
}

const invoked = process.argv[1]
if (invoked !== undefined && pathToFileURL(resolve(invoked)).href === import.meta.url) {
  process.exit(main(resolve(import.meta.dirname, '..'), process.env))
}
