import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import type { Job } from './review/codex.ts'
import { type Deps, main, PROMPT_FILE, review, reviewDir, samePrBase } from './review.ts'
import { SCHEMA_FILE } from './review.ts'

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

const WAIVE =
  'A person who accepts the push without this review sets HOLLWARE_REVIEW_WAIVE="<reason>".'

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'review-'))
  made.push(root)
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim()
  git('init', '-q', '-b', 'main')
  mkdirSync(join(root, 'scripts', 'review'), { recursive: true })
  for (const path of [PROMPT_FILE, SCHEMA_FILE]) {
    writeFileSync(join(root, path), readFileSync(join(import.meta.dirname, '..', path)))
  }
  git('add', '-A')
  git('commit', '-q', '-m', 'chore: base')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  const commit = (file: string, text: string) => {
    writeFileSync(join(root, file), text)
    git('add', '-A')
    git('commit', '-q', '-m', `feat: ${file}`)
    return git('rev-parse', 'HEAD')
  }
  const on = (commit: string, deps: Deps, env = {}, branch: string | null = 'feat/a') =>
    review(root, env, { commit, branch }, deps)
  return { root, git, commit, on }
}

const HIGH = {
  severity: 'high',
  file: 'a.ts',
  line: 1,
  scenario: 'It drops a row.',
  fix: 'Keep it.',
}

function answer(findings: readonly object[] = [], questions: readonly object[] = []): string {
  return JSON.stringify({ summary: 'Read.', findings, questions })
}

function fake(answers: readonly string[], prBase: string | null = null) {
  const jobs: Job[] = []
  const deps: Deps = {
    runner: (job) => {
      jobs.push(job)
      const next = answers[jobs.length - 1]
      if (next === undefined) throw new Error('no answer left')
      return next
    },
    prBase: () => prBase,
    now: () => new Date(Date.UTC(2026, 11, 16, 12, 0, jobs.length)),
  }
  return { jobs, deps }
}

describe('the Codex review of a commit', () => {
  it('passes a change with only medium and low findings, and keeps its verdict for the tree and merge base', () => {
    const { root, git, commit, on } = repo()
    const head = commit('a.ts', 'one\n')
    const { jobs, deps } = fake([answer([{ ...HIGH, severity: 'medium' }])])
    expect(on(head, deps)).toEqual({
      ok: true,
      text: [
        'review: feat/a against refs/remotes/origin/main, round 1 of 4, gpt-6.3-astra.',
        'review: Read.',
        'review: note [medium] a.ts:1: It drops a row. Fix: Keep it.',
      ].join('\n'),
    })
    expect(jobs.map((job) => [job.head, job.mergeBase, job.deltaFrom])).toEqual([
      [head, git('rev-parse', 'HEAD^'), null],
    ])
    expect(jobs[0]?.prompt.split('\n').at(-1)).toBe(
      'This is round 1 of 4 of this branch against `refs/remotes/origin/main`.',
    )
    expect(on(head, deps).text).toContain('origin/main, the verdict kept for this tree.')
    expect(readdirSync(reviewDir(root))).toEqual([
      `${git('rev-parse', 'HEAD^{tree}')}-${git('rev-parse', 'HEAD^')}.json`,
    ])
    expect(jobs).toHaveLength(1)
  })

  it('keeps the verdict of each reviewer separate for a tree and an identical diff', () => {
    const { commit, on } = repo()
    const head = commit('a.ts', 'one')
    const { deps, jobs } = fake([answer(), answer([HIGH])])
    const env = { HOLLWARE_REVIEW_MODEL: 'claude-opus-5-5' }
    expect([
      on(head, deps).ok,
      on(head, deps, env).ok,
      on(head, deps).ok,
      on(head, deps, env).ok,
    ]).toEqual([true, false, true, false])
    expect(jobs.map((j) => j.model)).toEqual(['gpt-6.3-astra', 'claude-opus-5-5'])
  })

  it('blocks on a critical or high finding or a question, and passes with a waiver without running Codex', () => {
    const { root, commit, on } = repo()
    const head = commit('a.ts', 'one\n')
    const question = { question: 'Who may do it?', recommendation: 'Owners.' }
    for (const [given, printed] of [
      [answer([HIGH]), 'review: BLOCKS [high] a.ts:1: It drops a row. Fix: Keep it.'],
      [answer([{ ...HIGH, severity: 'critical' }]), 'review: BLOCKS [critical] a.ts:1'],
      [answer([], [question]), 'review: for a person: Who may do it? Recommendation: Owners.'],
    ]) {
      rmSync(reviewDir(root), { recursive: true, force: true })
      const verdict = on(head, fake([given ?? '']).deps)
      expect(verdict.ok).toBe(false)
      expect(verdict.text).toContain(`${printed}`)
      expect(verdict.text.endsWith(`\n${WAIVE}`)).toBe(true)
    }
    const { jobs, deps } = fake([])
    expect(on(head, deps, { HOLLWARE_REVIEW_WAIVE: ' codex is down ' })).toEqual({
      ok: true,
      text: 'review: feat/a waived by HOLLWARE_REVIEW_WAIVE: codex is down',
    })
    expect(jobs).toEqual([])
  })

  it('fails closed when Codex gives no verdict, answers outside the schema or holds a token', () => {
    const { root, commit, on } = repo()
    const head = commit('a.ts', 'one\n')
    const token = answer([{ ...HIGH, severity: 'low', fix: `ghp_${'a'.repeat(36)}` }])
    for (const [given, reason] of [
      [[], 'no answer left'],
      [['{"summary": "Read."}'], 'The reviewer answered outside the output schema'],
      [
        [answer([{ ...HIGH, fix: 'T' }]).replace('"T"', `"hw_pat_\\u0030${'0'.repeat(51)}"`)],
        'the review holds what looks like a private key or a token, so it is not kept',
      ],
      [[token], 'the review holds what looks like a private key or a token, so it is not kept'],
    ] as const) {
      expect(on(head, fake(given).deps)).toEqual({
        ok: false,
        text: `review: no verdict for feat/a: ${reason}\n${WAIVE}`,
      })
    }
    expect(existsSync(reviewDir(root))).toBe(false)
  })

  it('takes the base of the one open pull request of the branch, the remote tip for main and release, else origin/main', () => {
    const { root, git, commit, on } = repo()
    const stack = commit('s.ts', 'stack\n')
    git('update-ref', 'refs/remotes/origin/stack', stack)
    git('update-ref', 'refs/remotes/origin/release', stack)
    const head = commit('a.ts', 'one\n')
    const main = git('rev-parse', 'refs/remotes/origin/main')
    const based = (branch: string | null, prBase: string | null, env = {}) => {
      const { jobs, deps } = fake([answer()], prBase)
      const verdict = on(head, deps, env, branch)
      rmSync(reviewDir(root), { recursive: true, force: true })
      return [verdict.text.split(',')[0]?.split(' against ')[1], jobs[0]?.mergeBase]
    }
    expect(based('feat/a', 'stack')).toEqual(['refs/remotes/origin/stack', stack])
    expect(based('feat/a', null)).toEqual(['refs/remotes/origin/main', main])
    expect(based('release', 'main')).toEqual(['refs/remotes/origin/release', stack])
    expect(based('main', 'stack')).toEqual(['refs/remotes/origin/main', main])
    expect(based(null, 'stack')).toEqual(['refs/remotes/origin/main', main])
    expect(based('feat/a', null, { HOLLWARE_REVIEW_BASE: stack })).toEqual([stack, stack])
    expect(on(head, fake([], 'gone').deps)).toEqual({
      ok: false,
      text: `review: no verdict for feat/a: the base refs/remotes/origin/gone is no commit here: git fetch origin, or set HOLLWARE_REVIEW_BASE\n${WAIVE}`,
    })
    expect(on(stack, fake([], 'stack').deps)).toEqual({
      ok: true,
      text: 'review: feat/a adds nothing to refs/remotes/origin/stack',
    })
    expect(on(head, fake([answer()]).deps, {}, null).text).toMatch(/^review: [0-9a-f]{12} against/)
  })

  it('counts only the open pull request of this repository, and only when it is the one', () => {
    const own = { baseRefName: 'stack', isCrossRepository: false }
    const fork = { baseRefName: 'main', isCrossRepository: true }
    expect(samePrBase(JSON.stringify([own, fork]))).toBe('stack')
    expect(samePrBase(JSON.stringify([own, { ...own, baseRefName: 'main' }]))).toBeNull()
    expect(samePrBase(JSON.stringify([fork]))).toBeNull()
  })

  it('reuses the verdict of the same diff, and gives the next round the delta and the open findings', () => {
    const { git, commit, on } = repo()
    const first = commit('a.ts', 'one\n')
    const { jobs, deps } = fake([answer([HIGH]), answer([HIGH]), answer(), answer([HIGH])])
    expect(on(first, deps).ok).toBe(false)
    git('checkout', '-q', 'HEAD^')
    git('update-ref', 'refs/remotes/origin/main', commit('z.ts', 'zero\n'))
    git('cherry-pick', first)
    const rebased = git('rev-parse', 'HEAD')
    expect(on(rebased, deps).text).toContain('the verdict of the same diff')
    const second = commit('b.ts', 'two\n')
    expect(on(second, deps).text).toContain('round 2 of 4')
    const third = commit('c.ts', 'three\n')
    expect(on(third, deps).text).toContain('round 3 of 4')
    const fourth = commit('d.ts', 'four\n')
    expect(on(fourth, deps).text).toContain('round 1 of 4')
    expect(jobs.map((job) => [job.deltaFrom, job.prior.findings.length])).toEqual([
      [null, 0],
      [rebased, 1],
      [second, 1],
      [third, 0],
    ])
    const other = commit('e.ts', 'five\n')
    expect(on(other, fake([answer()]).deps, {}, 'feat/b').text).toContain('round 1 of 4')
  })

  it('follows the branch through a verdict it had already: a revert and an amended message count as its latest round', () => {
    const { git, commit, on } = repo()
    const env = { HOLLWARE_REVIEW_MAX_ROUNDS: '1' }
    const { jobs, deps: base } = fake([answer(), answer([HIGH]), answer()])
    let seconds = 0
    const deps = { ...base, now: () => new Date(Date.UTC(2026, 11, 16, 12, 0, (seconds += 1))) }
    expect(on(commit('a.ts', 'one\n'), deps, env).ok).toBe(true)
    expect(on(commit('a.ts', 'two\n'), deps, env).ok).toBe(false)
    const reverted = commit('a.ts', 'one\n')
    expect(on(reverted, deps, env).ok).toBe(true)
    expect(on(commit('b.ts', 'three\n'), deps, env).ok).toBe(true)
    expect(jobs.map((job) => job.deltaFrom)).toEqual([null, expect.any(String), reverted])

    git('commit', '-q', '--amend', '-m', 'feat: reworded')
    const amended = git('rev-parse', 'HEAD')
    expect(on(amended, deps, env).ok).toBe(true)
    on(
      commit('c.ts', 'four\n'),
      {
        ...deps,
        runner: (job) => {
          jobs.push(job)
          return answer()
        },
      },
      env,
    )
    expect(jobs.at(-1)?.deltaFrom).toBe(amended)
  })

  it('follows a branch that takes the verdict of another branch or of the same diff on a newer base', () => {
    const { git, commit, on } = repo()
    const env = { HOLLWARE_REVIEW_MAX_ROUNDS: '1' }
    const { jobs, deps: base } = fake([answer(), answer(), answer([HIGH]), answer()])
    let seconds = 0
    const deps = { ...base, now: () => new Date(Date.UTC(2026, 11, 16, 12, 0, (seconds += 1))) }
    const first = commit('a.ts', 'one\n')
    on(first, deps, env)
    on(first, deps, env, 'feat/b')
    on(commit('b.ts', 'two\n'), deps, env, 'feat/b')
    expect(jobs.at(-1)?.deltaFrom).toBe(first)

    expect(on(commit('b.ts', 'three\n'), deps, env, 'feat/b').ok).toBe(false)
    commit('b.ts', 'two\n')
    const branch = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'origin/main')
    git('update-ref', 'refs/remotes/origin/main', commit('other.ts', 'four\n'))
    git('checkout', '-q', branch)
    git('merge', '-q', '--no-edit', 'origin/main')
    const merged = git('rev-parse', 'HEAD')
    expect(on(merged, deps, env, 'feat/b').text).toContain('the verdict of the same diff')
    expect(on(commit('c.ts', 'five\n'), deps, env, 'feat/b').ok).toBe(true)
    expect(jobs.at(-1)?.deltaFrom).toBe(merged)
  })

  it('blocks once the rounds are spent, running Codex no more, until a waiver', () => {
    const { git, commit, on } = repo()
    const env = { HOLLWARE_REVIEW_MAX_ROUNDS: '2' }
    const { jobs, deps } = fake([answer([HIGH]), answer([HIGH]), answer(), answer()])
    const first = commit('a.ts', '1\n')
    expect(on(first, deps, env).ok).toBe(false)
    expect(on(commit('b.ts', '2\n'), deps, env).ok).toBe(false)
    expect(jobs[1]?.prompt).toContain('It is the final round')
    const spentHead = commit('c.ts', '3\n')
    const spent = on(spentHead, deps, env)
    expect(spent.ok).toBe(false)
    expect(spent.text.split('\n')[0]).toBe(
      'review: feat/a against refs/remotes/origin/main, round 2 of 2: no round is left.',
    )
    expect(jobs).toHaveLength(2)
    git('checkout', '-q', `${first}^`)
    expect(on(commit('d.ts', '4\n'), deps, env).text).toContain('round 1 of 2, ')
    expect(jobs[2]?.deltaFrom).toBeNull()
    git('checkout', '-q', spentHead)
    git('update-ref', 'refs/remotes/origin/main', spentHead)
    expect(on(commit('e.ts', '5\n'), deps, env).text).toContain('round 1 of 2, ')
  })

  it('reads the prompt and schema of the merge base, those of the commit only when the base has none', () => {
    const { root, git, commit, on } = repo()
    writeFileSync(join(root, PROMPT_FILE), 'Base prompt {{round}}.')
    git('update-ref', 'refs/remotes/origin/main', commit('base.ts', 'base\n'))
    writeFileSync(join(root, PROMPT_FILE), 'Head prompt.')
    const { jobs, deps } = fake([answer(), answer()])
    on(commit('a.ts', 'one\n'), deps)
    git('rm', '-q', PROMPT_FILE)
    git('commit', '-q', '-m', 'chore: no prompt')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    writeFileSync(join(root, PROMPT_FILE), 'Head prompt.')
    const verdict = on(commit('b.ts', 'two\n'), deps, {}, 'feat/b')
    expect(jobs.map((job) => job.prompt)).toEqual(['Base prompt 1.', 'Head prompt.'])
    expect(verdict.text.split('\n')[0]).toContain(
      'with the prompt and schema of the commit, as the base has none.',
    )
  })

  it('keeps one verdict for every worktree of the repository, and reviews HEAD from the command', () => {
    const { root, git, commit } = repo()
    const head = commit('a.ts', 'one\n')
    const tree = join(mkdtempSync(join(tmpdir(), 'review-worktree-')), 'w')
    made.push(tree)
    git('worktree', 'add', '-q', '-b', 'feat/a', tree, head)
    const { jobs, deps } = fake([answer()])
    expect(main(tree, {}, deps)).toBe(0)
    expect(main(root, {}, deps)).toBe(0)
    expect(jobs).toHaveLength(1)
    expect(readdirSync(join(root, '.git', 'hollware-review'))).toHaveLength(1)
    commit('b.ts', 'two\n')
    expect(main(root, {}, fake([answer([HIGH])]).deps)).toBe(1)
  })
})
