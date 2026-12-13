import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vite-plus/test'
import { attestation, HEADER, localChecks, NAMESPACE, VERIFIER } from '../../scripts/pre-push.ts'

const gitEnv = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
}

let dir: string
let keys: string

function git(...args: string[]): string {
  return execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH ?? '', ...gitEnv },
  }).trim()
}

function key(name: string): string {
  const path = join(keys, name)
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', path])
  return path
}

function commit(subject: string): string {
  writeFileSync(join(dir, 'file.txt'), subject)
  git('add', '-A')
  git('commit', '-q', '--allow-empty', '-m', subject)
  return git('rev-parse', 'HEAD')
}

function note(
  on: string,
  signer: string,
  overrides: { tree?: string; checks?: readonly string[]; header?: string } = {},
): void {
  const text = join(keys, 'attestation')
  const body = attestation({
    commit: on,
    tree: overrides.tree ?? git('rev-parse', `${on}^{tree}`),
    node: 'v24.21.0',
    pnpm: '12.11.2',
    date: '2026-12-13T12:00:00.000Z',
    checks: overrides.checks ?? localChecks(),
  })
  writeFileSync(text, body.replace(HEADER, overrides.header ?? HEADER))
  rmSync(`${text}.sig`, { force: true })
  execFileSync('ssh-keygen', ['-q', '-Y', 'sign', '-f', signer, '-n', NAMESPACE, text])
  const path = join(keys, 'note')
  writeFileSync(path, readFileSync(text, 'utf8') + readFileSync(`${text}.sig`, 'utf8'))
  git('notes', '--ref=local-checks', 'add', '-f', '-F', path, on)
}

function verify(sha: string, ref = 'refs/pull/1/merge') {
  const run = spawnSync('bash', [VERIFIER], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', ...gitEnv, CHECKED_SHA: sha, REF: ref },
  })
  expect(readdirSync(join(dir, '.git')).filter((name) => name.startsWith('local-checks.'))).toEqual(
    [],
  )
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

let owner: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'verify-local-checks-'))
  keys = mkdtempSync(join(tmpdir(), 'verify-local-checks-keys-'))
  owner = key('owner')
  git('init', '-q', '-b', 'main')
  mkdirSync(join(dir, '.github'))
  writeFileSync(
    join(dir, '.github', 'allowed_signers'),
    `sergio namespaces="${NAMESPACE}" ${readFileSync(`${owner}.pub`, 'utf8').split(' ').slice(0, 2).join(' ')}\n`,
  )
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  rmSync(keys, { recursive: true, force: true })
})

describe('verify-local-checks.sh', () => {
  test('accepts the tree of a commit whose note the owner signed with every check', () => {
    const sha = commit('feat: one')
    note(sha, owner)
    const result = verify(sha)
    expect(result.status).toBe(0)
    expect(result.stdout).toBe(
      `The tree ${git('rev-parse', 'HEAD^{tree}')} of ${sha} passed vp run check:local on ${sha}, 2026-12-13T12:00:00.000Z, Node.js v24.21.0, pnpm 12.11.2.\n`,
    )
  })

  test('accepts a commit with no note whose tree another commit attested, as a squash merge makes', () => {
    const checked = commit('feat: one')
    note(checked, owner)
    git('commit', '-q', '--amend', '-m', 'feat: one (#1)')
    const merged = git('rev-parse', 'HEAD')
    expect(merged).not.toBe(checked)
    const result = verify(merged)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`passed vp run check:local on ${checked},`)
  })

  test('refuses a tree with no attestation, and on main says that the pull request was not up to date', () => {
    const attested = commit('feat: one')
    note(attested, owner)
    const sha = commit('feat: two')
    const tree = git('rev-parse', 'HEAD^{tree}')

    const pull = verify(sha)
    expect(pull.status).toBe(1)
    expect(pull.stderr).toBe(
      `::error::No signed attestation holds the tree ${tree} of ${sha}. Run node scripts/pre-push.ts --attest origin on a checkout of ${sha}, then run this job again.\n`,
    )

    const main = verify(sha, 'refs/heads/main')
    expect(main.status).toBe(1)
    expect(main.stderr).toBe(
      `::error::No signed attestation holds the tree ${tree} of ${sha}: a pull request merged before it was up to date with main gives main a tree no one checked. Check out main and run node scripts/pre-push.ts --attest origin, then run this job again.\n`,
    )
  })

  test('refuses an attestation signed by a key that .github/allowed_signers does not hold', () => {
    const sha = commit('feat: one')
    note(sha, key('stranger'))
    const result = verify(sha)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      'does not hold: its signature is not one of a key of .github/allowed_signers for hollware-local-checks.',
    )
  })

  test('refuses an attestation of another version', () => {
    const sha = commit('feat: one')
    note(sha, owner, { header: 'hollware-local-checks v0' })
    expect(verify(sha).stderr).toContain(
      'does not hold: it does not start with hollware-local-checks v1.',
    )
  })

  test('refuses an attestation that lacks a check of check:local, or adds one', () => {
    const sha = commit('feat: one')
    note(sha, owner, { checks: localChecks().slice(0, -1) })
    const missing = verify(sha)
    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain(
      `does not hold: its checks are not those of check:local: ${localChecks().length - 1}a${localChecks().length} > ${localChecks().at(-1)} .`,
    )

    note(sha, owner, { checks: [...localChecks(), 'true'] })
    expect(verify(sha).status).toBe(1)
  })

  test('needs the commit to verify', () => {
    const run = spawnSync('bash', [VERIFIER], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', ...gitEnv },
    })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('CHECKED_SHA: CHECKED_SHA is required')
  })

  test('refuses a commit that is not in the clone', () => {
    commit('feat: one')
    const missing = 'f'.repeat(40)
    const result = verify(missing)
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(`::error::The commit ${missing} is not in this clone.\n`)
  })

  test('takes a note only for the tree it names', () => {
    const sha = commit('feat: one')
    note(sha, owner, { tree: '0'.repeat(40) })
    expect(verify(sha).stderr).toContain('::error::No signed attestation holds the tree')
  })
})
