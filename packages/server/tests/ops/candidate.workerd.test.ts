import { describe, expect, it } from 'vitest'

import { addedProblems, compileCandidate } from '../../src/ops/candidate.ts'
import { PAGES } from './recipe-world.ts'

const problem = (identity: readonly unknown[] | undefined, path = 'p', message = 'm') => ({
  path,
  message,
  fix: 'f',
  ...(identity === undefined ? {} : { identity }),
})

describe('addedProblems', () => {
  it('counts each identity as often as it stands, so a second of the same kind is added', () => {
    const one = ['binds', 'pages', 'landing', 'cover']

    expect(addedProblems([problem(one)], [problem(one), problem(one, 'q')])).toEqual([
      { path: 'q', message: 'm', fix: 'f' },
    ])
  })

  it('tells two problems of one path and message apart by their identity, and matches the rest by both', () => {
    expect(
      addedProblems(
        [problem(['binds', 'pages', 'landing', 'cover']), problem(undefined, 'x', 'y')],
        [problem(['binds', 'pages', 'landing', 'ctaUrl']), problem(undefined, 'x', 'y')],
      ),
    ).toEqual([{ path: 'p', message: 'm', fix: 'f' }])
  })
})

describe('compileCandidate', () => {
  it('answers the problems of a governed value and of a layout together', () => {
    const answer = compileCandidate('cand', {
      ...PAGES,
      recipes: { bad: { revision: 0, nodes: [] } },
      layouts: { pages: { revision: 1, default: 'gone', field: null } },
    })

    expect('problems' in answer ? answer.problems.map((one) => one.path) : []).toEqual([
      'sites.cand.recipes.bad.revision',
      'sites.cand.recipes.bad.nodes',
      'sites.cand.layouts.pages.default',
    ])
  })
})
