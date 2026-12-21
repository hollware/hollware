import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import rootConfig from '../vite.config.ts'
import { headRef, reviewPushed } from './review.ts'

export const RELEASE = 'refs/heads/release'
export const NOTES = 'refs/notes/local-checks'
export const NAMESPACE = 'hollware-local-checks'
export const HEADER = 'hollware-local-checks v1'
export const HOOK = 'node scripts/pre-push.ts "$@"'
export const CHECK = ['vp', 'run', 'check:local'] as const
export const VERIFIER = resolve(import.meta.dirname, '../.github/scripts/verify-local-checks.sh')

const REMOTE_NOTES = 'refs/notes/local-checks-remote'

export interface PushedRef {
  readonly localSha: string
  readonly remoteRef: string
}

export type Verdict =
  | { readonly kind: 'skip' }
  | { readonly kind: 'verified' }
  | { readonly kind: 'check' }
  | { readonly kind: 'refuse'; readonly reason: string }

export interface PushState {
  readonly refs: readonly PushedRef[]
  readonly attested: (sha: string) => boolean
  readonly head: string
  readonly clean: boolean
}

export interface Facts {
  readonly commit: string
  readonly tree: string
  readonly node: string
  readonly pnpm: string
  readonly date: string
  readonly checks: readonly string[]
}

export interface Context {
  readonly cwd: string
  readonly key: string
  readonly check: readonly string[]
  readonly checks: readonly string[]
  readonly review: (cwd: string, refs: readonly PushedRef[]) => boolean
}

const DIRTY =
  'the working tree has changes that are not committed, and the checks would read them instead of the commit: commit them, then try again.'

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? Object.getOwnPropertyDescriptor(value, key)?.value
    : undefined
}

export function localChecks(config: unknown = rootConfig): string[] {
  const command = field(field(field(field(config, 'run'), 'tasks'), 'check:local'), 'command')
  return Array.isArray(command) ? command.map(String) : []
}

export function parseRefs(input: string): PushedRef[] {
  return input
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .flatMap(([, localSha, remoteRef]) =>
      localSha === undefined || remoteRef === undefined ? [] : [{ localSha, remoteRef }],
    )
}

export function decide(state: PushState): Verdict {
  const pushed = state.refs.filter(
    (ref) =>
      ref.remoteRef !== RELEASE &&
      !ref.remoteRef.startsWith('refs/notes/') &&
      !/^0+$/.test(ref.localSha),
  )
  if (pushed.length === 0) return { kind: 'skip' }
  if (pushed.every((ref) => state.attested(ref.localSha))) return { kind: 'verified' }
  if (!state.clean) return { kind: 'refuse', reason: DIRTY }
  if (pushed.some((ref) => ref.localSha !== state.head)) {
    return {
      kind: 'refuse',
      reason:
        'it pushes a commit that is not checked out, and the checks read the one that is: check it out and push again.',
    }
  }
  return { kind: 'check' }
}

export function attestation(facts: Facts): string {
  return [
    HEADER,
    `commit ${facts.commit}`,
    `tree ${facts.tree}`,
    `node ${facts.node}`,
    `pnpm ${facts.pnpm}`,
    `date ${facts.date}`,
    ...facts.checks.map((check) => `check ${check}`),
    '',
  ].join('\n')
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function isClean(cwd: string): boolean {
  return git(cwd, 'status', '--porcelain') === ''
}

function attested(cwd: string, sha: string): boolean {
  return (
    spawnSync('bash', [VERIFIER], {
      cwd,
      env: { ...process.env, CHECKED_SHA: sha },
      stdio: 'ignore',
    }).status === 0
  )
}

function sign(context: Context, commit: string): void {
  const work = mkdtempSync(join(tmpdir(), 'hollware-attestation-'))
  try {
    const text = join(work, 'attestation')
    writeFileSync(
      text,
      attestation({
        commit,
        tree: git(context.cwd, 'rev-parse', `${commit}^{tree}`),
        node: process.version,
        pnpm: execFileSync('pnpm', ['--version'], { cwd: context.cwd, encoding: 'utf8' }).trim(),
        date: new Date().toISOString(),
        checks: context.checks,
      }),
    )
    execFileSync('ssh-keygen', ['-q', '-Y', 'sign', '-f', context.key, '-n', NAMESPACE, text], {
      stdio: ['inherit', 'ignore', 'inherit'],
    })
    const note = join(work, 'note')
    writeFileSync(note, readFileSync(text, 'utf8') + readFileSync(`${text}.sig`, 'utf8'))
    git(context.cwd, 'notes', '--ref=local-checks', 'add', '-f', '-F', note, commit)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

export function publish(cwd: string, remote: string): void {
  if (git(cwd, 'ls-remote', remote, NOTES) !== '') {
    git(cwd, 'fetch', '--quiet', '--no-tags', remote, `+${NOTES}:${REMOTE_NOTES}`)
    git(cwd, 'notes', '--ref=local-checks', 'merge', '--quiet', '-s', 'ours', REMOTE_NOTES)
  }
  git(cwd, 'push', '--quiet', remote, `${NOTES}:${NOTES}`)
  console.error(`pre-push: the attestations of the local checks are on ${remote}.`)
}

function reviewed(context: Context, refs: readonly PushedRef[]): boolean {
  if (context.review(context.cwd, refs)) return true
  console.error('pre-push: the adversarial review did not pass, so nothing is signed or sent.')
  return false
}

export function checkAndSign(context: Context, remote: string, refs: readonly PushedRef[]): number {
  const head = git(context.cwd, 'rev-parse', 'HEAD')
  if (!refs.some((ref) => ref.localSha === head)) {
    console.error(
      'pre-push: HEAD is not the commit pushed any more, so nothing is signed: try again.',
    )
    return 1
  }
  if (!reviewed(context, refs)) return 1
  console.error(
    'pre-push: running vp run check:local. GitHub may close the connection while it runs; once it passes, push again and it is instant. node scripts/pre-push.ts --attest origin before git push avoids the wait.',
  )
  const [command = '', ...args] = context.check
  const run = spawnSync(command, args, {
    cwd: context.cwd,
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  if (run.status !== 0) return run.status ?? 1
  if (git(context.cwd, 'rev-parse', 'HEAD') !== head || !isClean(context.cwd)) {
    console.error(
      'pre-push: the commit or the working tree changed while the checks ran, so nothing is signed: try again.',
    )
    return 1
  }
  sign(context, head)
  console.error(`pre-push: the tree of ${head.slice(0, 12)} passed the checks and is signed.`)
  publish(context.cwd, remote)
  return 0
}

function attest(context: Context, remote: string): number {
  if (!isClean(context.cwd)) {
    console.error(`pre-push: nothing attested: ${DIRTY}`)
    return 1
  }
  const refs = [headRef(context.cwd)]
  if (attested(context.cwd, git(context.cwd, 'rev-parse', 'HEAD'))) {
    if (!reviewed(context, refs)) return 1
    publish(context.cwd, remote)
    return 0
  }
  return checkAndSign(context, remote, refs)
}

export function main(args: readonly string[], context: Context, stdin: string): number {
  const attesting = args[0] === '--attest'
  const remote = attesting ? args[1] : args[0]
  if (remote === undefined) {
    console.error('Usage: node scripts/pre-push.ts <remote> (as the hook), or --attest <remote>')
    return 2
  }
  if (attesting) return attest(context, remote)
  const refs = parseRefs(stdin)
  const verdict = decide({
    refs,
    attested: (sha) => attested(context.cwd, sha),
    head: git(context.cwd, 'rev-parse', 'HEAD'),
    clean: isClean(context.cwd),
  })
  const live = refs.filter(
    (ref) => !ref.remoteRef.startsWith('refs/notes/') && !/^0+$/.test(ref.localSha),
  )
  switch (verdict.kind) {
    case 'skip':
      return reviewed(context, live) ? 0 : 1
    case 'verified':
      console.error('pre-push: this tree already passed vp run check:local, signed.')
      if (!reviewed(context, live)) return 1
      publish(context.cwd, remote)
      return 0
    case 'refuse':
      console.error(`pre-push: not pushed: ${verdict.reason}`)
      return 1
    case 'check':
      return checkAndSign(context, remote, live)
  }
}

const invoked = process.argv[1]
if (invoked !== undefined && pathToFileURL(resolve(invoked)).href === import.meta.url) {
  const args = process.argv.slice(2)
  const stdin = args[0] === '--attest' ? '' : readFileSync(0, 'utf8')
  process.exit(
    main(
      args,
      {
        cwd: resolve(import.meta.dirname, '..'),
        key: join(homedir(), '.ssh', 'id_ed25519'),
        check: CHECK,
        checks: localChecks(),
        review: reviewPushed,
      },
      stdin,
    ),
  )
}
