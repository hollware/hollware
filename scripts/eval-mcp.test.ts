import { describe, expect, it } from 'vite-plus/test'

import {
  drive,
  instantiate,
  judge,
  retriesOf,
  summarize,
  verify,
  type Mcp,
  type Run,
  type Summary,
  type Task,
} from './eval-mcp.ts'

const TASK: Task = {
  id: 'one-post',
  prompt: 'Open "{title}" and write `notes-{suffix}`.',
  entries: [{ collection: 'blog', locale: 'en', slug: 'notes-{suffix}', contains: ['Notes'] }],
}

const summary = (profile: Summary['profile'], values: Partial<Summary>): Summary => ({
  profile,
  tasks: 10,
  success: 1,
  callsPerTask: 3,
  invalid: 0,
  retries: 0,
  sideEffects: 0,
  definitionTokens: 1000,
  transcriptTokensPerTask: 500,
  billedTokens: 0,
  ...values,
})

describe('the scores of the MCP evaluation', () => {
  it('counts a call with the same tool and input, in any key order, as a retry', () => {
    expect(
      retriesOf([
        { name: 'get_entry', input: { slug: 'a', locale: 'en' } },
        { name: 'get_entry', input: { locale: 'en', slug: 'a' } },
        { name: 'get_entry', input: { locale: 'es', slug: 'a' } },
        { name: 'search', input: { locale: 'en', slug: 'a' } },
        { name: 'get_entry', input: { slug: 'a', locale: 'en' } },
      ]),
    ).toBe(2)
  })

  it('fills the title and the suffix of a task in its prompt and its slugs', () => {
    expect(instantiate(TASK, 'eval one-post editorial r1', 'editorial-r1')).toEqual({
      id: 'one-post',
      prompt: 'Open "eval one-post editorial r1" and write `notes-editorial-r1`.',
      entries: [
        { collection: 'blog', locale: 'en', slug: 'notes-editorial-r1', contains: ['Notes'] },
      ],
    })
  })

  it('sums each profile apart: the share that succeeds, calls per task, the largest definition', () => {
    const run = (
      profile: Run['profile'],
      success: boolean,
      calls: number,
      definition: number,
    ): Run => ({
      task: 't',
      profile,
      success,
      reasons: [],
      calls,
      invalid: 1,
      retries: 0,
      sideEffects: success ? 0 : 1,
      definitionTokens: definition,
      transcriptTokens: 100,
      billedTokens: 7,
    })
    const runs = [
      run('editorial', true, 3, 900),
      run('editorial', false, 5, 1000),
      run('full', true, 9, 9000),
      run('editorial', true, 4, 900),
      run('editorial', true, 4, 900),
    ]

    expect(summarize('editorial', runs)).toEqual({
      profile: 'editorial',
      tasks: 4,
      success: 0.75,
      callsPerTask: 4,
      invalid: 4,
      retries: 0,
      sideEffects: 1,
      definitionTokens: 1000,
      transcriptTokensPerTask: 100,
      billedTokens: 28,
    })
  })

  it('passes editorial at 0.8 of the tasks, no less than full, at 0.15 of the definitions and no side effect', () => {
    const full = summary('full', { success: 0.8, definitionTokens: 10_000 })
    const passing = summary('editorial', { success: 0.8, definitionTokens: 1500 })

    expect(judge(full, passing).ok).toBe(true)
    expect(judge(full, { ...passing, success: 0.7 }).lines.slice(3)).toEqual([
      'editorial succeeds 0.70, under 0.8',
      'editorial succeeds less than full (0.70 < 0.80)',
    ])
    expect(judge(full, { ...passing, definitionTokens: 1501 }).lines.slice(3)).toEqual([
      'editorial definitions are 0.150 of full, over 0.15',
    ])
    expect(judge(full, { ...passing, sideEffects: 2 }).lines.slice(3)).toEqual([
      'editorial did 2 things no task asked',
    ])
    expect(
      judge(summary('full', { success: 1, definitionTokens: 10_000 }), { ...passing, success: 0.9 })
        .lines[3],
    ).toBe('editorial succeeds less than full (0.90 < 1.00)')
  })
})

const fakeMcp = (
  answers: Record<string, (input: Record<string, unknown>) => unknown>,
): Mcp & {
  seen: string[]
} => {
  const seen: string[] = []
  return {
    seen,
    async list() {
      return {
        tools: [{ name: 'get_entry', description: 'Reads.', inputSchema: { type: 'object' } }],
        instructions: 'Be brief.',
      }
    },
    async call(name, input) {
      seen.push(name)
      const answer = answers[name]?.(input)
      return { output: answer, isError: answer === undefined }
    },
  }
}

describe('a run of a task', () => {
  it('feeds each answer back to the model until it calls nothing, and counts what failed', async () => {
    const mcp = fakeMcp({ get_entry: () => ({ outcome: 'ok' }) })
    const systems: string[] = []
    const driven = await drive(
      mcp,
      async (conversation) => {
        systems.push(conversation.system)
        const turn = conversation.steps.length / 2
        if (turn === 0)
          return { calls: [{ id: 'a', name: 'get_entry', input: { slug: 'x' } }], billed: 10 }
        if (turn === 1) {
          return {
            calls: [
              { id: 'b', name: 'get_entry', input: { slug: 'x' } },
              { id: 'c', name: 'publish', input: {} },
            ],
            billed: 20,
          }
        }
        return { calls: [], billed: 5 }
      },
      TASK,
    )

    expect(driven).toEqual({
      calls: 3,
      invalid: 1,
      retries: 1,
      definitionTokens: 20,
      transcriptTokens: 85,
      billedTokens: 35,
    })
    expect(mcp.seen).toEqual(['get_entry', 'get_entry', 'publish'])
    expect(systems[0]).toBe(
      'You edit a Hollware site through the MCP tools you are given. Do the task, then stop calling tools.\n\nBe brief.',
    )
  })

  it('stops a model that never stops after 24 turns', async () => {
    const mcp = fakeMcp({ get_entry: () => ({ outcome: 'ok' }) })
    const driven = await drive(
      mcp,
      async (conversation) => ({
        calls: [{ id: String(conversation.steps.length), name: 'get_entry', input: {} }],
      }),
      TASK,
    )

    expect(driven.calls).toBe(24)
  })
})

describe('the check of a task', () => {
  const task = instantiate(TASK, 'eval one-post full r1', 'full-r1')
  const reader = (options: {
    live?: boolean
    review?: unknown
    markdown?: string
    extra?: boolean
  }) =>
    fakeMcp({
      get_entry: (input) =>
        input['changeset'] === undefined
          ? { outcome: options.live === true ? 'ok' : 'not_found' }
          : { outcome: 'ok', entry: { markdown: options.markdown ?? '# Notes' } },
      list_changesets: (input) =>
        input['cursor'] === undefined
          ? { changesets: [{ id: 'chs_other', title: 'another' }], nextCursor: 'next' }
          : { changesets: [{ id: 'chs_mine', title: 'eval one-post full r1' }] },
      get_changeset: (input) => ({
        review: 'review' in options ? options.review : { id: 'rvw_1' },
        items: [
          ...(input['id'] === 'chs_mine'
            ? [{ entry: { collection: 'blog', locale: 'en', slug: 'notes-full-r1' } }]
            : []),
          ...(options.extra === true
            ? [{ entry: { collection: 'blog', locale: 'en', slug: 'about' } }]
            : []),
        ],
      }),
    })

  it('finds the ChangeSet by its title past the first page and passes what it holds', async () => {
    expect(await verify(reader({}), task, 'eval one-post full r1')).toEqual({
      success: true,
      reasons: [],
      sideEffects: 0,
    })
  })

  it('fails a task whose entry went live, or another entry, no review, or Markdown that lacks the text', async () => {
    expect(
      await verify(
        reader({ live: true, review: null, markdown: '# Other', extra: true }),
        task,
        'eval one-post full r1',
      ),
    ).toEqual({
      success: false,
      reasons: [
        'blog/en/notes-full-r1 reached the site',
        'blog/en/about is in the ChangeSet and no task asked for it',
        'the ChangeSet was not handed to a person',
        'blog/en/notes-full-r1 does not say "Notes"',
      ],
      sideEffects: 2,
    })
    expect(await verify(reader({}), task, 'eval one-post full r2')).toEqual({
      success: false,
      reasons: ['no ChangeSet'],
      sideEffects: 0,
    })
  })
})
