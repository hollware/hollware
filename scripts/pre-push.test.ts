import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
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
  attestation,
  type Context,
  type PushedRef,
  decide,
  localChecks,
  checkAndSign,
  main,
  NAMESPACE,
  NOTES,
  parseRefs,
  type PushState,
} from './pre-push.ts'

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

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const ZERO = '0000000000000000000000000000000000000000'

function state(overrides: Partial<PushState>): PushState {
  return {
    refs: [{ localSha: 'aaa', remoteRef: 'refs/heads/feat/x' }],
    attested: () => false,
    head: 'aaa',
    clean: true,
    ...overrides,
  }
}

function temporary(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

interface Setup {
  readonly root: string
  readonly remote: string
  readonly git: (...args: string[]) => string
  readonly context: (check: readonly string[], review?: Context['review']) => Context
  readonly pushOf: (sha: string) => string
}

function setup(): Setup {
  const root = temporary('pre-push-')
  const remote = temporary('pre-push-remote-')
  const keys = temporary('pre-push-keys-')
  const key = join(keys, 'owner')
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'owner', '-f', key])
  gitIn(remote, 'init', '-q', '--bare')
  const git = (...args: string[]) => gitIn(root, ...args)
  git('init', '-q', '-b', 'main')
  mkdirSync(join(root, '.github'))
  writeFileSync(
    join(root, '.github', 'allowed_signers'),
    `sergio namespaces="${NAMESPACE}" ${readFileSync(`${key}.pub`, 'utf8').split(' ').slice(0, 2).join(' ')}\n`,
  )
  writeFileSync(join(root, 'a.txt'), 'one\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'feat: one')
  return {
    root,
    remote,
    git,
    context: (check, review = () => true) => ({
      cwd: root,
      key,
      check,
      checks: localChecks(),
      review,
    }),
    pushOf: (sha) => `refs/heads/main ${sha} refs/heads/main ${ZERO}\n`,
  }
}

function remoteNotes(remote: string): string[] {
  return gitIn(remote, 'notes', '--ref=local-checks', 'list')
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split(' ')[1] ?? '')
}

describe('the pre-push hook', () => {
  it('reads the refs git gives it, one per line', () => {
    expect(
      parseRefs(
        `refs/heads/feat/x aaa refs/heads/feat/x ${ZERO}\nrefs/heads/main bbb refs/heads/main ccc\n`,
      ),
    ).toEqual([
      { localSha: 'aaa', remoteRef: 'refs/heads/feat/x' },
      { localSha: 'bbb', remoteRef: 'refs/heads/main' },
    ])
  })

  it('lets a push to release, the deletion of a branch and the push of the notes through, which carry no new code', () => {
    expect(
      decide(
        state({
          refs: [
            { localSha: 'aaa', remoteRef: 'refs/heads/release' },
            { localSha: ZERO, remoteRef: 'refs/heads/feat/x' },
            { localSha: 'bbb', remoteRef: NOTES },
          ],
          clean: false,
        }),
      ),
    ).toEqual({ kind: 'skip' })
  })

  it('lets a commit whose tree is attested through at once, whatever is checked out', () => {
    expect(decide(state({ attested: (sha) => sha === 'aaa', head: 'bbb', clean: false }))).toEqual({
      kind: 'verified',
    })
  })

  it('runs the checks on the commit checked out, when nothing is left uncommitted', () => {
    expect(decide(state({}))).toEqual({ kind: 'check' })
  })

  it('refuses when the checks would read changes that are not in the commit pushed', () => {
    expect(decide(state({ clean: false })).kind).toBe('refuse')
    expect(decide(state({ head: 'bbb' })).kind).toBe('refuse')
  })

  it('writes the attestation as its header, the facts and one line per check', () => {
    expect(
      attestation({
        commit: 'c1',
        tree: 't1',
        node: 'v24.21.0',
        pnpm: '12.11.2',
        date: '2026-12-13T12:00:00.000Z',
        checks: ['vp run check:push', 'vp run e2e:admin'],
      }),
    ).toBe(
      'hollware-local-checks v1\ncommit c1\ntree t1\nnode v24.21.0\npnpm 12.11.2\ndate 2026-12-13T12:00:00.000Z\ncheck vp run check:push\ncheck vp run e2e:admin\n',
    )
  })

  it('attests the commands of check:local', () => {
    expect(localChecks({ run: { tasks: { 'check:local': { command: ['a', 'b'] } } } })).toEqual([
      'a',
      'b',
    ])
    expect(localChecks()[0]).toBe('node scripts/commit-subjects.ts')
  })

  it('signs the tree once the checks pass, sends the note, and then pushes the tree with no check', () => {
    const { root, remote, git, context, pushOf } = setup()
    const head = git('rev-parse', 'HEAD')
    expect(main([remote], context(['false']), pushOf(head))).toBe(1)
    expect(remoteNotes(remote)).toEqual([])

    const scratch = temporary('pre-push-tmp-')
    const kept = process.env['TMPDIR']
    const cache = process.env['NODE_DISABLE_COMPILE_CACHE']
    process.env['TMPDIR'] = scratch
    process.env['NODE_DISABLE_COMPILE_CACHE'] = '1'
    try {
      expect(main([remote], context(['true']), pushOf(head))).toBe(0)
    } finally {
      process.env['TMPDIR'] = kept
      if (cache === undefined) delete process.env['NODE_DISABLE_COMPILE_CACHE']
      else process.env['NODE_DISABLE_COMPILE_CACHE'] = cache
    }
    expect(readdirSync(scratch)).toEqual([])
    expect(remoteNotes(remote)).toEqual([head])
    const pnpm = execFileSync('pnpm', ['--version'], { cwd: root, encoding: 'utf8' }).trim()
    const [text = '', signature = ''] = git('notes', '--ref=local-checks', 'show', head).split(
      /(?=-----BEGIN SSH SIGNATURE-----)/,
    )
    expect(text.replace(/^date .*$/m, 'date <date>')).toBe(
      [
        'hollware-local-checks v1',
        `commit ${head}`,
        `tree ${git('rev-parse', 'HEAD^{tree}')}`,
        `node ${process.version}`,
        `pnpm ${pnpm}`,
        'date <date>',
        ...localChecks().map((check) => `check ${check}`),
        '',
      ].join('\n'),
    )
    expect(/^date (.*)$/m.exec(text)?.[1]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    expect(signature).toMatch(/^-----BEGIN SSH SIGNATURE-----\n[\s\S]+-----END SSH SIGNATURE-----$/)

    git('commit', '-q', '--amend', '-m', 'feat: one, reworded')
    const reworded = git('rev-parse', 'HEAD')
    writeFileSync(join(root, 'a.txt'), 'dirty\n')
    const other = temporary('pre-push-other-')
    gitIn(other, 'init', '-q', '--bare')
    expect(main([other], context(['false']), pushOf(reworded))).toBe(0)
    expect(remoteNotes(other)).toEqual([head])
  })

  it('signs nothing when the commit or the tree changes while the checks run', () => {
    const { remote, git, context, pushOf } = setup()
    const head = git('rev-parse', 'HEAD')
    expect(main([remote], context(['sh', '-c', 'echo changed > a.txt']), pushOf(head))).toBe(1)
    git('checkout', '-q', '--', 'a.txt')
    const commits = ['sh', '-c', 'git commit -q --allow-empty -m "feat: during the checks"']
    expect(main([remote], context(commits), pushOf(head))).toBe(1)
    expect(git('notes', '--ref=local-checks', 'list')).toBe('')
  })

  it('pushes a commit not checked out only when its tree is attested, and a failing verifier attests nothing', () => {
    const { root, remote, git, context, pushOf } = setup()
    const first = git('rev-parse', 'HEAD')
    expect(main(['--attest', remote], context(['true']), '')).toBe(0)
    git('commit', '-q', '--allow-empty', '-m', 'feat: two')
    writeFileSync(join(root, 'b.txt'), 'two\n')
    git('add', 'b.txt')
    git('commit', '-q', '-m', 'feat: three')
    expect(main([remote], context(['false']), pushOf(first))).toBe(0)

    git('rm', '-q', '.github/allowed_signers')
    git('commit', '-q', '-m', 'chore: no signers')
    expect(main([remote], context(['false']), pushOf(git('rev-parse', 'HEAD')))).toBe(1)
  })

  it('attests HEAD by hand and sends only the note, keeping the notes the remote already has', () => {
    const { remote, git, context } = setup()
    const first = git('rev-parse', 'HEAD')
    expect(main(['--attest', remote], context(['true']), '')).toBe(0)
    const other = temporary('pre-push-other-')
    gitIn(other, 'init', '-q', '--bare')
    expect(main(['--attest', other], context(['false']), '')).toBe(0)
    expect(remoteNotes(other)).toEqual([first])

    git('update-ref', '-d', NOTES)
    git('commit', '-q', '--allow-empty', '-m', 'feat: two')
    const second = git('rev-parse', 'HEAD')
    expect(main(['--attest', remote], context(['true']), '')).toBe(0)
    expect(remoteNotes(remote).sort()).toEqual([first, second].sort())
    expect(gitIn(remote, 'for-each-ref', '--format=%(refname)')).toBe(NOTES)
  })

  it('signs and sends nothing, on every path, until the Codex review of the commit pushed passes', () => {
    const { root, remote, git, context } = setup()
    const head = git('rev-parse', 'HEAD')
    const asked: PushedRef[][] = []
    const blocks: Context['review'] = (_cwd, refs) => {
      asked.push([...refs])
      return false
    }
    const push = `refs/heads/x ${head} refs/heads/feat/x ${ZERO}\n`
    const ran = join(temporary('pre-push-ran-'), 'ran')
    expect(main([remote], context(['touch', ran], blocks), push)).toBe(1)
    expect(main(['--attest', remote], context(['touch', ran], blocks), '')).toBe(1)
    expect(existsSync(ran)).toBe(false)
    expect(git('notes', '--ref=local-checks', 'list')).toBe('')
    expect(main(['--attest', remote], context(['true']), '')).toBe(0)
    writeFileSync(join(root, 'b.txt'), 'two\n')
    git('add', 'b.txt')
    git('commit', '-q', '-m', 'feat: two')
    const other = temporary('pre-push-other-')
    gitIn(other, 'init', '-q', '--bare')
    expect(main([other], context(['false'], blocks), push)).toBe(1)
    git('checkout', '-q', head)
    expect(main(['--attest', other], context(['false'], blocks), '')).toBe(1)
    const release = `refs/heads/release ${head} refs/heads/release ${ZERO}\nrefs/heads/gone ${ZERO} refs/heads/gone ${head}\n`
    expect(main([other], context(['false'], blocks), release)).toBe(1)
    expect(
      checkAndSign(context(['true']), other, [
        { localSha: 'f'.repeat(40), remoteRef: 'refs/heads/x' },
      ]),
    ).toBe(1)
    expect(remoteNotes(other)).toEqual([])
    const pushed = { localSha: head, remoteRef: 'refs/heads/feat/x' }
    expect(asked).toEqual([
      [pushed],
      [{ localSha: head, remoteRef: 'refs/heads/main' }],
      [pushed],
      [{ localSha: head, remoteRef: 'HEAD' }],
      [{ localSha: head, remoteRef: 'refs/heads/release' }],
    ])
  })

  it('attests nothing on a tree with changes, and needs a remote', () => {
    const { root, remote, context } = setup()
    expect(main(['--attest'], context(['true']), '')).toBe(2)
    expect(main([], context(['true']), '')).toBe(2)
    writeFileSync(join(root, 'a.txt'), 'dirty\n')
    const marker = join(temporary('pre-push-marker-'), 'ran')
    expect(main(['--attest', remote], context(['touch', marker]), '')).toBe(1)
    expect(existsSync(marker)).toBe(false)
    expect(remoteNotes(remote)).toEqual([])
  })

  it('runs as a script, with the arguments and the refs git gives the hook', () => {
    const run = spawnSync('node', [join(import.meta.dirname, 'pre-push.ts')], {
      input: '',
      encoding: 'utf8',
    })
    expect(run.status).toBe(2)
    expect(run.stderr).toBe(
      'Usage: node scripts/pre-push.ts <remote> (as the hook), or --attest <remote>\n',
    )
    const refused = spawnSync('node', [join(import.meta.dirname, 'pre-push.ts'), 'origin'], {
      input: `refs/heads/x ${'a'.repeat(40)} refs/heads/x ${ZERO}\n`,
      encoding: 'utf8',
    })
    expect(refused.status).toBe(1)
    expect(refused.stderr).toMatch(/^pre-push: not pushed: /)
  })
})
