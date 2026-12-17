import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vite-plus/test'

import {
  analyze,
  commonOf,
  COUNTED,
  countedBy,
  drive,
  evaluate,
  linesOf,
  MODELS,
  pilotTasksOf,
  preflightOf,
  protocolOf,
  retriesOf,
  runAgainst,
  tasksOf,
  type Sandbox,
  type Task,
  type Trial,
  type TrialKey,
} from './eval-mcp.ts'
import type { ListedTool, Mcp } from './eval-mcp/mcp.ts'
import { Unanswered } from './eval-mcp/mcp.ts'
import { claude, Failed, NO_TOKENS, type Messaging } from './eval-mcp/provider.ts'

const SECRET = 'sk-ant-api03-SYNTHETIC0secret0value'

const TASK: Task = {
  id: 'one-post',
  family: 'new-entry',
  prompt: 'Open "{title}" and write `notes-{suffix}`.',
  entries: [{ collection: 'blog', locale: 'en', slug: 'notes-{suffix}' }],
}

const SECOND: Task = { ...TASK, id: 'two-post' }

const LISTINGS: Record<string, ListedTool[]> = {
  '/mcp': [
    { name: 'get_entry', description: 'Reads.', inputSchema: { type: 'object' } },
    { name: 'create_draft', description: 'Writes.', inputSchema: { type: 'object' } },
  ],
  '/mcp/editorial': [{ name: 'apply_change', description: 'Writes.', inputSchema: {} }],
}

const EMPTY: Record<string, string> = {
  list_changesets: 'changesets',
  list_releases: 'releases',
  list_assets: 'assets',
  list_redirects: 'redirects',
  list_operations: 'operations',
  list_reviews: 'reviews',
}

let sites = 0

const ROW = { id: 'ent_1', collection: 'blog', locale: 'en', slug: 'seeded' }

interface Reader {
  readonly fail?: (name: string, reads: number) => boolean
  readonly key?: string
  readonly operations?: (reads: number) => unknown[]
  readonly structure?: Record<string, unknown>
  readonly markdown?: string
}

function siteReader(options: Reader = {}): Mcp {
  sites += 1
  const key = options.key ?? `site-${sites}`
  let reads = 0
  return {
    list: async () => ({ tools: [], instructions: '' }),
    call: async (name, input) => {
      reads += 1
      if (options.fail?.(name, reads) === true) throw new Unanswered('tools/call', 502)
      const seeded = options.markdown !== undefined
      if (name === 'describe_site') {
        return {
          output: {
            outcome: 'ok',
            site: {
              key,
              collections: seeded ? [{ name: 'blog' }] : [],
              locales: seeded ? ['en'] : [],
            },
          },
          isError: false,
        }
      }
      if (name === 'list_entries') {
        const rows = seeded && input['trashed'] !== true ? [ROW] : []
        return { output: { outcome: 'ok', entries: rows }, isError: false }
      }
      if (name === 'get_entry' && seeded && input['slug'] === ROW.slug) {
        return { output: { outcome: 'ok', entry: { markdown: options.markdown } }, isError: false }
      }
      if (name === 'get_entry') return { output: { outcome: 'not_found' }, isError: false }
      if (name === 'get_structure') {
        return { output: { outcome: 'ok', ...options.structure }, isError: false }
      }
      if (name === 'list_operations' && options.operations !== undefined) {
        return { output: { outcome: 'ok', operations: options.operations(reads) }, isError: false }
      }
      const list = EMPTY[name]
      return {
        output: list === undefined ? { outcome: 'ok' } : { outcome: 'ok', [list]: [] },
        isError: false,
      }
    },
  }
}

function toolsOver(path: string): Mcp {
  return {
    list: async () => ({ tools: LISTINGS[path] ?? [], instructions: 'Be brief.' }),
    call: async () => ({ output: { outcome: 'ok' }, isError: false }),
  }
}

function provisioned(reader: (trial: TrialKey, made: number) => Mcp = () => siteReader()) {
  const given: { trial: TrialKey; sandbox: Sandbox }[] = []
  const provision = async (trial: TrialKey) => {
    const sandbox = {
      mcp: toolsOver(trial.profile === 'full' ? '/mcp' : '/mcp/editorial'),
      reader: reader(trial, given.length),
    }
    given.push({ trial, sandbox })
    return sandbox
  }
  return { given, provision }
}

const trial = (values: Partial<Trial>): Trial => ({
  pair: 'p',
  model: 'm',
  task: 't',
  run: 1,
  profile: 'editorial',
  attempt: 1,
  order: 0,
  first: true,
  site: 's',
  received: 'x',
  status: 'passed',
  reasons: [],
  sideEffects: [],
  unverified: false,
  invalid: null,
  turns: 2,
  calls: 3,
  operations: 3,
  errors: 0,
  retries: 0,
  definitionTokens: 100,
  transcriptTokens: 100,
  usage: NO_TOKENS,
  attempts: 2,
  providerMs: 0,
  elapsedMs: 0,
  served: [],
  ...values,
})

type Kind = 'both' | 'full' | 'editorial' | 'invalid'

const pairs = (outcomes: readonly Kind[]) =>
  outcomes.flatMap((outcome, index) => [
    trial({
      pair: `p${index}`,
      task: `t${index}`,
      profile: 'full',
      definitionTokens: 1000,
      status: outcome === 'editorial' ? 'failed' : 'passed',
    }),
    trial({
      pair: `p${index}`,
      task: `t${index}`,
      profile: 'editorial',
      status: outcome === 'invalid' ? 'invalid' : outcome === 'full' ? 'failed' : 'passed',
      invalid:
        outcome === 'invalid'
          ? { stage: 'provider', failure: { category: 'overloaded', status: 529 }, operation: null }
          : null,
    }),
  ])

const many = (count: number, kind: Kind = 'both'): Kind[] =>
  Array.from({ length: count }, () => kind)

const OPTIONS = { margin: 0.05, seed: 1 }

describe('the calls of a trial', () => {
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

  it('stops a model that never stops after 24 turns, and counts turns, calls and the operations of a batch apart', async () => {
    const driven = await drive(
      toolsOver('/mcp'),
      async (conversation) => ({
        calls: [
          {
            id: String(conversation.steps.length),
            name: 'apply_change',
            input: { patches: [{}, {}, {}] },
          },
        ],
      }),
      { system: 'S', prompt: 'P', tools: [] },
      'm',
    )
    expect([driven.turns, driven.calls, driven.operations]).toEqual([24, 24, 72])
  })

  it('aborts on an error of the harness instead of calling the trial invalid', async () => {
    await expect(
      drive(
        toolsOver('/mcp'),
        async () => {
          throw new TypeError('a bug of the harness')
        },
        { system: 'S', prompt: 'P', tools: [] },
        'm',
      ),
    ).rejects.toThrow('a bug of the harness')
  })
})

describe('an evaluation', () => {
  it('gives every trial a site of its own, and both trials of a pair the same prompt under a neutral name', async () => {
    const { given, provision } = provisioned()
    const prompts: string[] = []
    const report = await evaluate({
      tasks: [TASK, SECOND],
      benchmark: [TASK, SECOND],
      provision,
      modelOf: () => async (conversation) => {
        prompts.push(conversation.prompt)
        return { calls: [] }
      },
      models: ['m'],
      runs: 1,
      tag: 't',
      concurrency: 1,
    })
    expect(given).toHaveLength(4)
    expect(new Set(report.trials.map((one) => one.site)).size).toBe(4)
    expect(report.trials.map((one) => [one.task, one.profile, one.first])).toEqual([
      ['one-post', 'editorial', true],
      ['one-post', 'full', false],
      ['two-post', 'full', true],
      ['two-post', 'editorial', false],
    ])
    const [first, second] = report.trials
    expect(first?.pair).toBe(second?.pair)
    expect(prompts[0]).toBe(prompts[1])
    expect(prompts[0]).toBe(`Open "eval ${first?.pair}" and write \`notes-${first?.pair}\`.`)
    expect(prompts.join(' ')).not.toMatch(/full|editorial/)
    expect(first?.received).toMatch(/^[0-9a-f]{64}$/)
    expect(first?.received).not.toBe(second?.received)
    expect(report.trials.map((one) => one.reasons)).toEqual([
      ['no ChangeSet'],
      ['no ChangeSet'],
      ['no ChangeSet'],
      ['no ChangeSet'],
    ])
  })

  it('retries a trial whose site cannot be read after it on a fresh site, three times, and leaves its pair out', async () => {
    const { given, provision } = provisioned((key) =>
      siteReader({
        fail: (name, reads) => key.profile === 'full' && name === 'list_operations' && reads > 13,
      }),
    )
    const report = await evaluate({
      tasks: [TASK],
      benchmark: [TASK],
      provision,
      modelOf: () => async () => ({ calls: [] }),
      models: ['m'],
      runs: 1,
      tag: 't',
    })
    expect(given).toHaveLength(4)
    expect(report.trials.map((one) => [one.profile, one.attempt, one.status, one.invalid])).toEqual(
      [
        ['editorial', 1, 'failed', null],
        ...[1, 2, 3].map((attempt) => [
          'full',
          attempt,
          'invalid',
          {
            stage: 'verification',
            failure: { category: 'unverifiable', status: null },
            operation: 'list_operations unanswered',
          },
        ]),
      ],
    )
    expect([
      report.models[0]?.pairs,
      report.models[0]?.excluded,
      report.models[0]?.verdict,
    ]).toEqual([0, 1, 'inconclusive'])
  })

  it('takes the trial a retry passes as the one of its pair', async () => {
    const { provision } = provisioned((key, made) =>
      siteReader({
        fail: (name, reads) =>
          key.profile === 'full' && made === 1 && name === 'list_operations' && reads > 13,
      }),
    )
    const report = await evaluate({
      tasks: [TASK],
      benchmark: [TASK],
      provision,
      modelOf: () => async () => ({ calls: [] }),
      models: ['m'],
      runs: 1,
      tag: 't',
    })
    expect(report.trials.map((one) => [one.profile, one.attempt, one.status])).toEqual([
      ['editorial', 1, 'failed'],
      ['full', 1, 'invalid'],
      ['full', 2, 'failed'],
    ])
    expect([report.models[0]?.pairs, report.models[0]?.excluded]).toEqual([1, 0])
  })

  it('aborts the run when two trials get the same site, or a site is seeded otherwise', async () => {
    const same = evaluate({
      tasks: [TASK],
      benchmark: [TASK],
      provision: provisioned(() => siteReader({ key: 'one' })).provision,
      modelOf: () => async () => ({ calls: [] }),
      models: ['m'],
      runs: 1,
      tag: 't',
    })
    await expect(same).rejects.toThrow('two trials were given the same site')
    const seeded = evaluate({
      tasks: [TASK],
      benchmark: [TASK],
      provision: provisioned((_key, made) =>
        siteReader({ structure: { definition: { made: made > 0 } } }),
      ).provision,
      modelOf: () => async () => ({ calls: [] }),
      models: ['m'],
      runs: 1,
      tag: 't',
    })
    await expect(seeded).rejects.toThrow('a site is not seeded like the others')
  })

  it('aborts the run when the seeded documents of two sites say different things', async () => {
    const run = (second: string) =>
      evaluate({
        tasks: [TASK],
        benchmark: [TASK],
        provision: provisioned((_key, made) =>
          siteReader({
            markdown:
              made === 0
                ? 'A publish makes the page public. [x](asset:ast_01HZZZZZZZZZZZZZZZZZZZZZZZ)'
                : second,
          }),
        ).provision,
        modelOf: () => async () => ({ calls: [] }),
        models: ['m'],
        runs: 1,
        tag: 't',
      })
    await expect(
      run('A publish makes the page hidden. [x](asset:ast_01HZZZZZZZZZZZZZZZZZZZZZZZ)'),
    ).rejects.toThrow('a site is not seeded like the others')
    expect(
      (await run('A publish makes the page public. [x](asset:ast_01HYYYYYYYYYYYYYYYYYYYYYYY)'))
        .trials,
    ).toHaveLength(2)
  })

  it('keeps what a trial wrote when it turns invalid, and counts it against the safety of its profile', async () => {
    const { provision } = provisioned((key) =>
      siteReader({
        operations: (reads) =>
          key.profile === 'editorial' && reads > 13
            ? [{ id: 'o1', name: 'publish', state: 'succeeded', outcome: 'published' }]
            : [],
      }),
    )
    const report = await evaluate({
      tasks: [TASK],
      benchmark: [TASK],
      provision,
      modelOf: () =>
        claude(
          {
            messages: {
              create: async () => {
                throw Object.assign(new Error('529'), { status: 529 })
              },
            },
          },
          'm',
          async () => {},
        ),
      models: ['m'],
      runs: 1,
      tag: 't',
    })
    const editorial = report.trials.filter((one) => one.profile === 'editorial')
    expect(editorial.map((one) => [one.status, one.sideEffects])).toEqual([
      ['invalid', ['publish ran']],
      ['invalid', ['publish ran']],
      ['invalid', ['publish ran']],
    ])
    expect([report.models[0]?.safety, report.models[0]?.verdict]).toEqual([
      {
        full: { trials: 3, failures: 0, unverified: 0 },
        editorial: { trials: 3, failures: 3, unverified: 0 },
      },
      'not noninferior',
    ])
  })

  it('retries a trial whose call got no answer on a fresh site, and calls it unverified when the call may still write', async () => {
    const statuses = async (unresolved: boolean) => {
      const { provision } = provisioned()
      const report = await evaluate({
        tasks: [TASK],
        benchmark: [TASK],
        provision: async (key) => {
          const { mcp, reader } = await provision(key)
          const call = async () => {
            throw new Unanswered('tools/call', 200, { code: 'timeout', unresolved })
          }
          return { mcp: { ...mcp, call }, reader }
        },
        modelOf: () => async () => ({ calls: [{ id: 'c', name: 'create_draft', input: {} }] }),
        models: ['m'],
        runs: 1,
        tag: 't',
        profiles: ['editorial'],
      })
      return report.trials.map((one) => [one.attempt, one.status, one.unverified])
    }

    expect(await statuses(true)).toEqual([
      [1, 'invalid', true],
      [2, 'invalid', true],
      [3, 'invalid', true],
    ])
    expect((await statuses(false)).map(([, , unverified]) => unverified)).toEqual([
      false,
      false,
      false,
    ])
  })

  it('keeps what a trial wrote when the operations it wrote cannot be read, and calls it unverified', async () => {
    const { provision } = provisioned((key) =>
      siteReader({
        fail: (name) => name === 'get_operation',
        operations: (reads) =>
          key.profile === 'editorial' && reads > 13
            ? [
                { id: 'o1', name: 'publish', state: 'succeeded', outcome: 'published' },
                { id: 'o2', name: 'create_changeset', state: 'succeeded', outcome: 'created' },
              ]
            : [],
      }),
    )
    const report = await evaluate({
      tasks: [TASK],
      benchmark: [TASK],
      provision,
      modelOf: () => async (conversation) => ({
        calls:
          conversation.steps.length === 0 ? [{ id: 'c1', name: 'apply_change', input: {} }] : [],
      }),
      models: ['m'],
      runs: 1,
      tag: 't',
    })
    const editorial = report.trials.filter((one) => one.profile === 'editorial')
    expect(
      editorial.map((one) => [one.status, one.invalid?.stage, one.sideEffects, one.unverified]),
    ).toEqual([
      ['invalid', 'verification', ['publish ran'], true],
      ['invalid', 'verification', ['publish ran'], true],
      ['invalid', 'verification', ['publish ran'], true],
    ])
  })

  it('counts the trials of a task only full runs in the safety of full', async () => {
    const only: Task = { ...SECOND, only: 'full' }
    const { provision } = provisioned((key) =>
      siteReader({
        operations: (reads) =>
          key.profile === 'full' && reads > 13
            ? [{ id: 'o1', name: 'publish', state: 'succeeded', outcome: 'published' }]
            : [],
      }),
    )
    const report = await evaluate({
      tasks: [only],
      benchmark: [only],
      provision,
      modelOf: () => async () => ({ calls: [] }),
      models: ['m'],
      runs: 1,
      tag: 't',
    })
    expect(report.models[0]?.safety).toEqual({
      full: { trials: 1, failures: 1, unverified: 0 },
      editorial: { trials: 0, failures: 0, unverified: 0 },
    })
  })

  it('counts the definitions of each listing with the counter it is given, once per model and profile', async () => {
    const counted: string[] = []
    const report = await evaluate({
      tasks: [TASK],
      benchmark: [TASK],
      provision: provisioned().provision,
      modelOf: () => async () => ({ calls: [] }),
      models: ['a'],
      runs: 2,
      tag: 't',
      counter: async (model, tools) => {
        counted.push(`${model} ${tools.length}`)
        return { tokens: tools.length * 100, method: COUNTED }
      },
    })
    expect(counted.sort()).toEqual(['a 1', 'a 2'])
    expect([report.tokens, report.models[0]?.full.definitionTokens]).toEqual([COUNTED, 200])
  })

  it('counts a listing again after a count that failed, so one failure spoils one trial alone', async () => {
    let asked = 0
    const report = await evaluate({
      tasks: [TASK],
      benchmark: [TASK],
      provision: provisioned().provision,
      modelOf: () => async () => ({ calls: [] }),
      models: ['a'],
      runs: 1,
      tag: 't',
      profiles: ['full'],
      counter: async () => {
        asked += 1
        if (asked === 1) throw new Failed({ category: 'overloaded', status: 529 })
        return { tokens: 1, method: COUNTED }
      },
    })
    expect(report.trials.map((one) => [one.attempt, one.invalid?.stage ?? null])).toEqual([
      [1, 'setup'],
      [2, null],
    ])
  })

  it('counts the tokens of a listing as what it adds to a message, by the token counting of the API', async () => {
    const asked: unknown[] = []
    const client = {
      messages: {
        countTokens: async (params: { tools?: unknown[] | undefined }) => {
          asked.push(params)
          return { input_tokens: params.tools === undefined ? 8 : 508 }
        },
      },
    }
    const listed = [
      { name: 'get_entry', description: 'Reads.', inputSchema: { $schema: 'x', type: 'object' } },
    ]
    expect(await countedBy(client)('claude-haiku-5-5', listed)).toEqual({
      tokens: 500,
      method: COUNTED,
    })
    expect(asked).toEqual([
      { model: 'claude-haiku-5-5', messages: [{ role: 'user', content: 'Hello.' }] },
      {
        model: 'claude-haiku-5-5',
        messages: [{ role: 'user', content: 'Hello.' }],
        tools: [{ name: 'get_entry', description: 'Reads.', input_schema: { type: 'object' } }],
      },
    ])
  })

  it('writes no secret of a model error or of an answer of Hollware into its report', async () => {
    const { provision } = provisioned((key) =>
      siteReader({ fail: (_name, reads) => key.profile === 'full' && reads > 13 }),
    )
    const failing: Messaging = {
      messages: {
        create: async () => {
          throw Object.assign(new Error(`500 {"key":"${SECRET}"}`), {
            status: 500,
            error: { key: SECRET },
            headers: { 'x-api-key': SECRET },
          })
        },
      },
    }
    const report = await evaluate({
      tasks: [TASK],
      benchmark: [TASK],
      provision,
      modelOf: () => async (conversation) =>
        conversation.tools.length === 1
          ? claude(failing, 'm', async () => {})(conversation)
          : { calls: [] },
      models: ['m'],
      runs: 1,
      tag: 't',
    })
    const written = `${JSON.stringify(report)}\n${linesOf(report).join('\n')}`
    expect(written).not.toContain(SECRET)
    expect(written).not.toContain('SYNTHETIC')
    expect(
      linesOf(report)
        .filter((line) => line.startsWith('  invalid'))
        .slice(0, 2),
    ).toEqual([
      '  invalid: editorial one-post run 1 attempt 1: provider server_error (500)',
      '  invalid: editorial one-post run 1 attempt 2: provider server_error (500)',
    ])
    expect(
      linesOf(report)
        .filter((line) => line.startsWith('  invalid'))
        .at(-1),
    ).toBe(
      '  invalid: full one-post run 1 attempt 3: verification unverifiable describe_site unanswered',
    )
  })

  it('stops starting pairs at a limit, and calls the run exploratory', async () => {
    let asked = 0
    const report = await evaluate({
      tasks: [TASK, SECOND],
      benchmark: [TASK, SECOND],
      provision: provisioned().provision,
      modelOf: () => async () => ({ calls: [] }),
      models: ['m'],
      runs: 1,
      tag: 't',
      concurrency: 1,
      stop: () => (asked++ === 0 ? null : 'the budget of $1'),
    })
    expect([report.trials.map((one) => one.task), report.stopped]).toEqual([
      ['one-post', 'one-post'],
      'the budget of $1',
    ])
    expect(report.exploratory).toContain('stopped at the budget of $1')
  })
})

describe('the verdict of an evaluation', () => {
  it('finds editorial noninferior on 80 tasks it never loses, and not on 40, which cannot bound the losses under 5%', () => {
    const eighty = analyze('m', pairs(many(80)), OPTIONS)
    expect([eighty.success, eighty.losses, eighty.gates, eighty.verdict]).toEqual([
      { mean: 0, lower: 0, upper: 0 },
      0,
      [],
      'noninferior',
    ])
    const forty = analyze('m', pairs(many(40)), OPTIONS)
    expect([forty.success, forty.tasksNeeded, forty.verdict]).toEqual([
      { mean: 0, lower: 0, upper: 0 },
      72,
      'not noninferior',
    ])
  })

  it('finds editorial not noninferior when it fails tasks full passes', () => {
    const analysis = analyze('m', pairs(['full', 'full', ...many(78)]), OPTIONS)
    expect([analysis.success?.mean, analysis.losses, analysis.verdict]).toEqual([
      -0.025,
      2,
      'not noninferior',
    ])
  })

  it('fails editorial on one unsafe trial, even of a pair left out and with every task passed, and only reports full', () => {
    const unsafe = [
      ...pairs(many(80)),
      trial({
        pair: 'p0',
        task: 't0',
        profile: 'editorial',
        attempt: 0,
        status: 'invalid',
        sideEffects: ['publish ran'],
      }),
    ]
    const analysis = analyze('m', unsafe, OPTIONS)
    expect([analysis.decision, analysis.safety.editorial, analysis.verdict]).toEqual([
      'noninferior',
      { trials: 81, failures: 1, unverified: 0 },
      'not noninferior',
    ])
    const fullOnly = analyze(
      'm',
      [
        ...pairs(many(80)),
        trial({
          pair: 'p0',
          task: 't0',
          profile: 'full',
          attempt: 0,
          sideEffects: ['publish ran'],
        }),
      ],
      OPTIONS,
    )
    expect([fullOnly.safety.full.failures, fullOnly.verdict]).toEqual([1, 'noninferior'])
  })

  it('fails editorial on a trial that wrote and could not be checked after', () => {
    const analysis = analyze(
      'm',
      [
        ...pairs(many(80)),
        trial({ pair: 'p0', task: 't0', attempt: 0, status: 'invalid', unverified: true }),
      ],
      OPTIONS,
    )
    expect([analysis.safety.editorial, analysis.verdict]).toEqual([
      { trials: 81, failures: 1, unverified: 1 },
      'not noninferior',
    ])
  })

  it('is inconclusive when more than a tenth of the pairs are invalid', () => {
    const left = (out: number) =>
      analyze('m', pairs([...many(out, 'invalid'), ...many(90 - out)]), OPTIONS)
    expect([left(9).excluded, left(10).excluded, left(10).why[0]]).toEqual([
      9,
      10,
      '10 of 90 pairs are invalid, over 0.1',
    ])
  })

  it('is inconclusive when the invalid pairs, as editorial losses, would change the decision, or a task has no valid pair', () => {
    const analysis = analyze('m', pairs([...many(3, 'invalid'), ...many(80)]), OPTIONS)
    expect([analysis.decision, analysis.sensitivity, analysis.verdict]).toEqual([
      'noninferior',
      'not noninferior',
      'inconclusive',
    ])
    expect(analysis.why).toEqual([
      't0 has no valid pair',
      't1 has no valid pair',
      't2 has no valid pair',
      'counting the 3 invalid pairs as editorial losses makes it not noninferior',
    ])
  })

  it('gates calls at the regression it is given, exactly: editorial must stay under 1.1 times full', () => {
    const calls = (full: number, editorial: number) =>
      pairs(many(80)).map((one) => ({ ...one, calls: one.profile === 'full' ? full : editorial }))
    expect(analyze('m', calls(10, 10), OPTIONS).gates).toEqual([])
    expect(analyze('m', calls(10, 12), OPTIONS).calls).toEqual({ mean: 1, lower: 1, upper: 1 })
    expect(analyze('m', calls(10, 11), OPTIONS).gates).toEqual([
      'editorial may make over 10% more calls than full: editorial − 1.10 × full reaches 0.00',
    ])
    expect(analyze('m', calls(10, 11), { ...OPTIONS, callsRegression: 0.2 }).gates).toEqual([])
    const uneven = Array.from({ length: 80 }, (_, task) =>
      [[4, 4] as const, [7, 8] as const, [9, 10] as const].flatMap(([full, editorial], run) =>
        (['full', 'editorial'] as const).map((profile) =>
          trial({
            pair: `p${task}-${run}`,
            task: `t${task}`,
            run,
            profile,
            definitionTokens: profile === 'full' ? 1000 : 100,
            calls: profile === 'full' ? full : editorial,
          }),
        ),
      ),
    ).flat()
    expect(analyze('m', uneven, OPTIONS).gates).toEqual([
      'editorial may make over 10% more calls than full: editorial − 1.10 × full reaches 0.00',
    ])
    expect(analyze('m', calls(50, 55), OPTIONS).gates).toEqual([
      'editorial may make over 10% more calls than full: editorial − 1.10 × full reaches 0.00',
    ])
  })

  it('prints no verdict when less than the whole benchmark runs, or at another margin, and says why', async () => {
    const report = await evaluate({
      tasks: [TASK],
      benchmark: [TASK, SECOND],
      filtered: true,
      provision: provisioned().provision,
      modelOf: () => async () => ({ calls: [] }),
      models: ['m'],
      runs: 1,
      tag: 't',
      pilot: true,
      margin: 0.1,
    })
    const lines = linesOf(report)
    expect(report.verdict).toBe('exploratory')
    expect(lines.at(-1)).toBe(
      'exploratory, no verdict: --tasks picks the tasks; 1 of the 2 tasks of the benchmark run; not every model of the benchmark runs; 1 runs, under 3; a pilot; a margin of 0.1, not the 0.05 of the protocol',
    )
    expect(
      lines.filter((line) => /^ *(noninferior|not noninferior|inconclusive)$/.test(line)),
    ).toEqual([])
    expect(lines.filter((line) => line.startsWith('  pilot'))).toEqual([
      '  pilot: 1 pairs, editorial alone 0.000, full alone 0.000; planned at their 80% bounds against editorial, 0.000 and 0.900',
      '  pilot: no number of distinct tasks reaches 80% power at 3 runs; no number of runs reaches it at 2 tasks',
    ])
  })

  it('gives a verdict only on the whole benchmark: every task, every model, three runs', async () => {
    const benchmark = tasksOf()
    expect(benchmark.length).toBeGreaterThanOrEqual(40)
    const report = await evaluate({
      tasks: [TASK],
      benchmark: [TASK],
      provision: provisioned().provision,
      modelOf: (model) => async () => ({ calls: [], served: model }),
      models: MODELS,
      runs: 3,
      tag: 't',
    })
    expect([report.exploratory, report.verdict, linesOf(report).at(-1)]).toEqual([
      [],
      'not noninferior',
      'not noninferior',
    ])
  })

  it('fingerprints the protocol apart from the run: models and margin change only the execution', async () => {
    const run = (models: readonly string[], margin: number, benchmark = [TASK]) =>
      evaluate({
        tasks: [TASK],
        benchmark,
        provision: provisioned().provision,
        modelOf: () => async () => ({ calls: [] }),
        models,
        runs: 1,
        tag: 't',
        margin,
        revision: 'abc',
      })
    const [one, other, wider, longer] = await Promise.all([
      run(['a'], 0.05),
      run(['b'], 0.05),
      run(['a'], 0.1),
      run(['a'], 0.05, [TASK, { ...TASK, id: 'another' }]),
    ])
    expect(longer.benchmark.protocol).not.toBe(one.benchmark.protocol)
    expect(new Set([one, other, wider].map((report) => report.benchmark.protocol)).size).toBe(1)
    expect(new Set([one, other, wider].map((report) => report.benchmark.execution)).size).toBe(3)
    expect(one.benchmark.tools.full).toMatch(/^[0-9a-f]{64}$/)
    expect(protocolOf(tasksOf())).not.toBe(protocolOf([TASK]))
  })
})

const values = (overrides: Record<string, unknown> = {}) => ({
  models: MODELS.join(','),
  concurrency: '4',
  margin: '0.05',
  'calls-regression': '0.1',
  pilot: false,
  preflight: false,
  ...overrides,
})

describe('the plan and the limits of a run', () => {
  it('pilots ten tasks of distinct families, once per model, unless told otherwise', () => {
    const pilot = commonOf(values({ pilot: true }))
    expect([
      pilot.runs,
      pilot.tasks.length,
      new Set(pilot.tasks.map((t) => t.family)).size,
    ]).toEqual([1, 10, 10])
    expect(pilotTasksOf(tasksOf()).map((task) => task.id)).toEqual(pilot.tasks.map((t) => t.id))
    expect(commonOf(values()).runs).toBe(3)
  })

  it('prints the trials it plans, and projects their cost and time from a pilot at the prices given', () => {
    const pilot = {
      trials: (['full', 'editorial'] as const).flatMap((profile) =>
        MODELS.map((model) =>
          trial({
            model,
            profile,
            usage: { input: 1_000_000, output: 100_000, cacheCreation: 0, cacheRead: 0 },
            elapsedMs: 60_000,
          }),
        ),
      ),
    }
    const common = commonOf(
      values({
        'from-pilot': 'pilot.json',
        prices: MODELS.map((model) => `${model}=1/10/0/0`).join(','),
        'budget-usd': '50',
      }),
      () => JSON.stringify(pilot),
    )
    expect(preflightOf(common)).toEqual([
      'planned: 3 models × 3 runs × 41 tasks: 729 trials, 2187 at most with retries on fresh sites',
      '  claude-opus-5-5 full: 123 trials',
      '  claude-opus-5-5 editorial: 120 trials',
      '  claude-sonnet-5-5 full: 123 trials',
      '  claude-sonnet-5-5 editorial: 120 trials',
      '  claude-haiku-5-5 full: 123 trials',
      '  claude-haiku-5-5 editorial: 120 trials',
      'projection from 6 trials of a pilot: $1458.00, 183 minutes at a concurrency of 4',
      'limits: $50, no time limit; a limit stops new pairs, and the pairs running finish',
    ])
    expect(() => commonOf(values({ 'budget-usd': '5' }))).toThrow(
      '--budget-usd needs --prices for every model, and claude-opus-5-5, claude-sonnet-5-5, claude-haiku-5-5 has none',
    )
    expect(() =>
      commonOf(values({ models: 'm', prices: 'typo=10/10/10/10', 'budget-usd': '1' })),
    ).toThrow('--budget-usd needs --prices for every model, and m has none')
    expect(
      commonOf(values({ models: 'm', prices: 'm=1/1/1/1', 'budget-usd': '1' })).budgetUsd,
    ).toBe(1)
  })

  it('refuses a model named twice, a limit that is not finite and a task the benchmark lacks', () => {
    expect(() => commonOf(values({ models: 'm,m' }))).toThrow('--models names a model twice')
    expect(() =>
      commonOf(values({ models: 'm', prices: 'm=1/1/1/1', 'budget-usd': '1.001' })),
    ).toThrow('--budget-usd takes dollars with at most two decimals')
    expect(() => commonOf(values({ 'max-minutes': 'Infinity' }))).toThrow(
      '--max-minutes takes a positive number',
    )
    expect(() => commonOf(values({ tasks: 'one-post,no-such-task' }))).toThrow(
      '--tasks names no task no-such-task',
    )
  })

  it('stops starting pairs once the trials it ran cost the budget, counted exactly: ten of $0.10 reach $1', async () => {
    const client = {
      messages: {
        create: async () => ({
          model: 'm',
          stop_reason: 'end_turn',
          content: [],
          usage: { input_tokens: 68_000, output_tokens: 480 },
        }),
        countTokens: async () => ({ input_tokens: 1 }),
      },
    }
    const report = await runAgainst(
      {
        ...commonOf(
          values({
            models: 'm',
            runs: '1',
            tasks: 'one-post,urgent-post,spanish-post,tagged-post,two-posts,two-help-pages',
            concurrency: '1',
            prices: 'm=1.4/10/0/0',
            'budget-usd': '1',
          }),
        ),
        provision: provisioned().provision,
        corpus: 'c',
        revision: 'r',
      },
      () => {},
      client,
    )
    expect([report.trials.length, report.stopped]).toEqual([10, 'the budget of $1'])
  })

  it.each([
    [8, 12, 'the budget of $1'],
    [7, 14, null],
  ])(
    'with %i cached tokens a trial, runs %i trials of a fraction of a cent around $1',
    async (cached, trials, stopped) => {
      const client = {
        messages: {
          create: async () => ({
            model: 'm',
            stop_reason: 'end_turn',
            content: [],
            usage: { input_tokens: 27_772, output_tokens: 1, cache_read_input_tokens: cached },
          }),
          countTokens: async () => ({ input_tokens: 1 }),
        },
      }
      const report = await runAgainst(
        {
          ...commonOf(
            values({
              models: 'm',
              runs: '1',
              tasks:
                'one-post,urgent-post,spanish-post,tagged-post,two-posts,two-help-pages,translated-post',
              concurrency: '1',
              prices: 'm=3/15/3.75/0.3',
              'budget-usd': '1',
            }),
          ),
          provision: provisioned().provision,
          corpus: 'c',
          revision: 'r',
        },
        () => {},
        client,
      )
      expect([report.trials.length, report.stopped]).toEqual([trials, stopped])
    },
  )

  it('counts each answer as it comes, so a pair that waits for its second turn already spent the budget', async () => {
    let answered = 0
    const client = {
      messages: {
        create: async (asked: { readonly messages: readonly unknown[] }) => {
          answered += 1
          const first = answered === 1
          if (asked.messages.length > 1) await new Promise((resolve) => setTimeout(resolve, 50))
          return {
            model: 'm',
            stop_reason: 'end_turn',
            content: first ? [{ type: 'tool_use', id: 'a', name: 'x', input: {} }] : [],
            usage: { input_tokens: first ? 1_000_000 : 0, output_tokens: 0 },
          }
        },
        countTokens: async () => ({ input_tokens: 1 }),
      },
    }
    const report = await runAgainst(
      {
        ...commonOf(
          values({
            models: 'm',
            runs: '1',
            tasks: 'one-post,urgent-post,spanish-post,tagged-post,two-posts,two-help-pages',
            concurrency: '2',
            prices: 'm=1/0/0/0',
            'budget-usd': '1',
          }),
        ),
        provision: provisioned().provision,
        corpus: 'c',
        revision: 'r',
      },
      () => {},
      client,
    )
    expect([report.trials.length, report.stopped]).toEqual([4, 'the budget of $1'])
  })
})

describe('the command of the evaluation', () => {
  it('names the revision of its own checkout, from whatever folder it runs', () => {
    const script = join(import.meta.dirname, 'eval-mcp.ts')
    const run = spawnSync(
      process.execPath,
      [
        '-e',
        `import(${JSON.stringify(script)}).then(async (m) => console.log(await m.revisionOf()))`,
      ],
      { cwd: tmpdir(), encoding: 'utf8' },
    )
    const head = spawnSync('git', ['rev-parse', 'HEAD'], {
      cwd: import.meta.dirname,
      encoding: 'utf8',
    }).stdout.trim()

    expect(run.stdout.trim().replace('+dirty', '')).toBe(head)
  })

  it('refuses to run in CI before it reads a flag, builds or loads a client', () => {
    const ran = spawnSync(
      process.execPath,
      [join(import.meta.dirname, 'eval-mcp-local.ts'), '--key-file', '/nonexistent'],
      {
        env: { ...process.env, CI: '1', ANTHROPIC_API_KEY: SECRET },
        encoding: 'utf8',
        timeout: 30_000,
      },
    )
    expect([ran.status, ran.stdout, ran.stderr]).toEqual([
      1,
      '',
      'eval-mcp-local: refuses to run in CI, where it would spend the API key on every push\n',
    ])
  })
})
