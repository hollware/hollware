import { describe, expect, it } from 'vite-plus/test'

import { audit, auditStep, writeReport } from '../src/auditor.ts'
import {
  allowOnly,
  mcpHollware,
  Refused,
  type AllowedTool,
  type Hollware,
  type ToolOutput,
} from '../src/hollware.ts'
import { mapMemory } from '../src/memory.ts'
import { record } from '../src/read.ts'

const REFUSAL = {
  code: 'insufficient_scope',
  message: 'This grant cannot read the statistics of the site.',
  fix: 'Ask a person of the admin for a grant that reaches them.',
}

function refusing(
  outputs: Partial<Record<AllowedTool, ToolOutput>>,
  refuses: (tool: AllowedTool, input: Readonly<Record<string, unknown>>) => boolean,
) {
  const calls: string[] = []
  const hollware: Hollware = {
    credential: async () => 'shared',
    call: async (tool: AllowedTool, input: Readonly<Record<string, unknown>>) => {
      calls.push(`${tool} ${JSON.stringify(input)}`)
      if (refuses(tool, input)) throw new Refused(REFUSAL.code, REFUSAL.message)
      return outputs[tool] ?? {}
    },
  }
  return { calls, hollware }
}

describe('a credential Hollware refuses a read', () => {
  it('reads Hollware’s refusal over MCP as a refusal, with its code', async () => {
    const hollware = mcpHollware({
      url: 'https://cms.example.com',
      token: 'hw_agt_narrow',
      fetch: async () =>
        Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: { content: [{ type: 'text', text: JSON.stringify(REFUSAL) }], isError: true },
        }),
    })

    const refused = await hollware.call('content_stats', {}).then(
      () => null,
      (error: unknown) => (error instanceof Refused ? [error.code, error.message] : String(error)),
    )

    expect(refused).toEqual([
      'insufficient_scope',
      'Hollware refused content_stats (insufficient_scope): This grant cannot read the statistics of the site.',
    ])
  })

  it('says in its report what it could not read, and never Nothing for what it did not check', async () => {
    const { calls, hollware } = refusing(
      {
        describe_site: {
          site: { key: 'docs', collections: [{ name: 'private' }, { name: 'reports' }] },
        },
        get_entry: { entry: null },
        create_draft: { outcome: 'saved' },
      },
      (tool, input) =>
        tool === 'content_stats' || (tool === 'list_entries' && input['collection'] === 'private'),
    )

    const audited = await audit(
      { hollware },
      { report: { collection: 'reports', locale: 'en' }, day: '2026-12-14' },
    )
    const drafted = calls.find((call) => call.startsWith('create_draft')) ?? ''
    const markdown = String(
      Reflect.get(JSON.parse(drafted.slice('create_draft '.length)), 'markdown'),
    )

    expect([audited, calls.map((call) => call.split(' ')[0])]).toEqual([
      { findings: 0 },
      [
        'describe_site',
        'list_entries',
        'describe_site',
        'list_entries',
        'content_stats',
        'get_entry',
        'create_draft',
      ],
    ])
    expect(markdown.split('\n## ').slice(1)).toEqual([
      'Read a lot, updated long ago\n\nNot checked: the statistics of the site are unavailable.\n',
      'Published, and failing the contracts now\n\nNot checked.\n',
      'What this audit read\n\nChecked: no collection.\nNot checked, as this credential cannot read them: private.\n',
    ])
  })

  it('keeps out of a report what an audit found once that its credential can no longer read', async () => {
    const memory = mapMemory()
    const outputs = (reachable: readonly string[]) =>
      refusing(
        {
          describe_site: {
            site: { key: 'docs', collections: [{ name: 'blog' }, { name: 'private' }] },
          },
          list_entries: { entries: [], nextCursor: null },
          get_entry: { entry: { id: 'ent_1', markdown: '# One' } },
          validate: {
            verdict: { errors: [{ severity: 'error', contract: 'links', message: 'Broken.' }] },
          },
          content_stats: { pages: [] },
          update_draft: { outcome: 'saved' },
        },
        (tool, input) =>
          tool === 'list_entries' && !reachable.includes(String(input['collection'])),
      )
    const listing = (collection: string) => ({
      entries: [{ id: 'ent_1', locale: 'en', slug: `${collection}-page` }],
      nextCursor: null,
    })
    const broad = outputs(['blog', 'private'])
    const narrow = outputs(['blog'])
    const answering = (base: Hollware): Hollware => ({
      credential: async () => 'shared',
      call: async (tool, input) => {
        const answer = await base.call(tool, input)
        return tool === 'list_entries' ? listing(String(input['collection'])) : answer
      },
    })
    const report = { collection: 'reports', locale: 'en' }

    await audit({ hollware: answering(broad.hollware), memory }, { report, day: '2026-12-14' })
    await audit({ hollware: answering(narrow.hollware), memory }, { report, day: '2026-12-14' })
    const written = narrow.calls.find((call) => call.startsWith('update_draft')) ?? ''
    const markdown = String(
      Reflect.get(JSON.parse(written.slice('update_draft '.length)), 'markdown'),
    )

    expect([markdown.includes('blog/en/blog-page'), markdown.includes('private')]).toEqual([
      true,
      true,
    ])
    expect(markdown.includes('private/en/private-page')).toBe(false)
  })

  it('keeps what an audit of one site found out of the report of another', async () => {
    const memory = mapMemory()
    const of = (key: string, failing: boolean) =>
      refusing(
        {
          describe_site: { site: { key, collections: [{ name: 'blog' }] } },
          list_entries: {
            entries: [{ id: 'ent_1', locale: 'en', slug: 'page' }],
            nextCursor: null,
          },
          get_entry: { entry: { id: 'ent_1', markdown: '# One' } },
          validate: {
            verdict: {
              errors: failing ? [{ severity: 'error', contract: 'links', message: 'Broken.' }] : [],
            },
          },
          content_stats: { pages: [] },
          update_draft: { outcome: 'saved' },
        },
        () => false,
      )
    const report = { collection: 'reports', locale: 'en' }
    const first = of('docs', true)
    const second = of('shop', false)

    await auditStep(
      { hollware: first.hollware, memory },
      { report, now: '2026-12-14T00:00:00.000Z' },
    )
    await auditStep(
      { hollware: second.hollware, memory },
      { report, now: '2026-12-14T00:00:00.000Z', perRun: 0 },
    )
    await writeReport({ hollware: second.hollware, memory }, { report, day: '2026-12-14' })
    const written = second.calls.find((call) => call.startsWith('update_draft')) ?? ''
    const markdown = String(
      Reflect.get(JSON.parse(written.slice('update_draft '.length)), 'markdown'),
    )

    expect(markdown.includes('Broken.')).toBe(false)
  })

  it('counts only the entries it checked, when others have their places since, in a new stable version or the same', async () => {
    const memory = mapMemory()
    const of = (stable: string, own: string) =>
      refusing(
        {
          describe_site: {
            site: {
              key: 'docs',
              collections: [{ name: 'docs', contentVersions: { aliases: { stable } } }],
            },
          },
          list_entries: {
            entries: ['intro', 'setup'].map((slug) => ({
              id: `ent_${own}_${slug}`,
              locale: 'en',
              slug,
            })),
            nextCursor: null,
          },
          get_entry: { entry: { id: 'ent_report', version: 1 } },
          validate: {
            verdict: { errors: [{ severity: 'error', contract: 'links', message: 'Broken.' }] },
          },
          content_stats: { outcome: 'ok', pages: [] },
          update_draft: { outcome: 'saved' },
        },
        () => false,
      )
    const report = { collection: 'reports', locale: 'en' }
    const reportFrom = async (stable: string, perRun: number | null, own = stable) => {
      const { calls, hollware } = of(stable, own)
      const answering: Hollware = {
        credential: async () => 'shared',
        call: async (tool, input) =>
          tool === 'get_entry' && input['collection'] === 'docs'
            ? { entry: { id: `ent_${own}_${String(input['slug'])}`, markdown: '# A' } }
            : hollware.call(tool, input),
      }
      const deps = { hollware: answering, memory }
      if (perRun !== null)
        await auditStep(deps, { report, now: '2026-12-14T00:00:00.000Z', perRun })
      await writeReport(deps, { report, day: '2026-12-14' })
      const written = calls.find((call) => call.startsWith('update_draft')) ?? ''
      const { markdown } = JSON.parse(written.slice('update_draft '.length))
      return [
        markdown.includes('Broken.'),
        markdown.includes('Not checked.'),
        markdown.includes('docs (1 of the 2 entries listed)'),
      ]
    }

    expect(await reportFrom('one', 1)).toEqual([true, false, true])
    expect(await reportFrom('one', 0)).toEqual([true, false, true])
    expect(await reportFrom('two', null)).toEqual([false, true, false])
    expect(await reportFrom('one', null)).toEqual([true, false, true])
    expect(await reportFrom('one', null, 'other')).toEqual([false, true, false])
    expect(await reportFrom('one', 0, 'other')).toEqual([false, true, false])
    expect(await reportFrom('one', null)).toEqual([false, true, false])
  })

  it('counts what it found in an entry only while the entry is as it was checked', async () => {
    const memory = mapMemory()
    let version = 1
    let read = 1
    const { calls, hollware } = refusing(
      {
        describe_site: { site: { key: 'docs', collections: [{ name: 'blog' }] } },
        get_entry: { entry: { id: 'ent_1', markdown: '# One' } },
        validate: {
          verdict: { errors: [{ severity: 'error', contract: 'links', message: 'Broken.' }] },
        },
        content_stats: { outcome: 'ok', pages: [] },
        update_draft: { outcome: 'saved' },
      },
      () => false,
    )
    const listing: Hollware = {
      credential: async () => 'shared',
      call: async (tool, input) =>
        tool === 'list_entries'
          ? { entries: [{ id: 'ent_1', version, locale: 'en', slug: 'page' }], nextCursor: null }
          : tool === 'get_entry' && input['collection'] === 'blog'
            ? { entry: { id: 'ent_1', version: read, markdown: '# One' } }
            : hollware.call(tool, input),
    }
    const deps = { hollware: listing, memory }
    const report = { collection: 'reports', locale: 'en' }
    const reported = async () => {
      await writeReport(deps, { report, day: '2026-12-14' })
      return (calls.at(-1) ?? '').includes('Broken.')
    }

    const step = await auditStep(deps, { report, now: '2026-12-14T00:00:00.000Z' })
    const same = await reported()
    version = 2

    expect([step, same, await reported()]).toEqual([{ checked: 1 }, true, false])

    read = 3
    await auditStep(deps, { report, now: '2026-12-14T00:00:00.000Z' })
    version = 3
    expect(await reported()).toBe(true)
  })

  it('forgets what it found in an entry that is no longer published when it reads it again', async () => {
    const memory = mapMemory()
    let published = true
    const { calls, hollware } = refusing(
      {
        describe_site: { site: { key: 'docs', collections: [{ name: 'blog' }] } },
        list_entries: { entries: [{ id: 'ent_1', locale: 'en', slug: 'page' }], nextCursor: null },
        validate: {
          verdict: { errors: [{ severity: 'error', contract: 'links', message: 'Broken.' }] },
        },
        content_stats: { outcome: 'ok', pages: [] },
        create_draft: { outcome: 'saved' },
      },
      () => false,
    )
    const reading: Hollware = {
      credential: async () => 'shared',
      call: async (tool, input) =>
        tool === 'get_entry' && input['collection'] === 'blog' && published
          ? { entry: { id: 'ent_1', markdown: '# One' } }
          : hollware.call(tool, input),
    }
    const reported = async () => {
      await audit(
        { hollware: reading, memory },
        { report: { collection: 'reports', locale: 'en' }, day: '2026-12-14' },
      )
      return (calls.at(-1) ?? '').includes('blog/en/page: error links: Broken.')
    }

    const before = await reported()
    published = false

    expect([before, await reported()]).toEqual([true, false])
    expect(
      await auditStep(
        { hollware: reading, memory },
        {
          report: { collection: 'reports', locale: 'en' },
          now: '2026-12-14T00:00:00.000Z',
        },
      ),
    ).toEqual({ checked: 0 })
  })

  it('keeps what one credential found out of the report of another that shares its memory', async () => {
    const memory = mapMemory()
    const outputs: Record<string, ToolOutput> = {
      describe_site: { site: { key: 'docs', collections: [{ name: 'blog' }] } },
      list_entries: { entries: [{ id: 'ent_1', locale: 'en', slug: 'page' }], nextCursor: null },
      get_entry: { entry: { id: 'ent_1', markdown: '# One' } },
      validate: {
        verdict: { errors: [{ severity: 'error', contract: 'links', message: 'Broken.' }] },
      },
      content_stats: { outcome: 'ok', pages: [] },
      update_draft: { outcome: 'saved' },
    }
    const written: string[] = []
    const as = (token: string) =>
      mcpHollware({
        url: 'https://cms.example.com',
        token,
        fetch: async (request) => {
          const params = record(record(await request.json())['params'])
          if (params['name'] === 'update_draft') written.push(JSON.stringify(params['arguments']))
          return Response.json({
            result: { structuredContent: outputs[String(params['name'])] ?? {} },
          })
        },
      })
    const report = { collection: 'reports', locale: 'en' }

    await auditStep({ hollware: as('broad'), memory }, { report, now: '2026-12-14T00:00:00.000Z' })
    await writeReport({ hollware: as('narrow'), memory }, { report, day: '2026-12-14' })
    await writeReport({ hollware: as('broad'), memory }, { report, day: '2026-12-14' })

    expect(written.map((markdown) => markdown.includes('Broken.'))).toEqual([false, true])
  })

  it('keeps what a client that names no credential found to that client, and shares it between those of one', async () => {
    const memory = mapMemory()
    const written: string[] = []
    const outputs: Record<string, ToolOutput> = {
      describe_site: { site: { key: 'docs', collections: [{ name: 'blog' }] } },
      list_entries: { entries: [{ id: 'ent_1', locale: 'en', slug: 'page' }], nextCursor: null },
      get_entry: { entry: { id: 'ent_1', markdown: '# One' } },
      validate: {
        verdict: { errors: [{ severity: 'error', contract: 'links', message: 'Broken.' }] },
      },
      content_stats: { outcome: 'ok', pages: [] },
      update_draft: { outcome: 'saved' },
    }
    const client = (credential?: () => Promise<string>) =>
      allowOnly(async (tool, input) => {
        if (tool === 'update_draft') written.push(String(input['markdown']))
        return outputs[tool] ?? {}
      }, credential)
    const report = { collection: 'reports', locale: 'en' }
    const broad = client()
    const reportBy = (hollware: Hollware) =>
      writeReport({ hollware, memory }, { report, day: '2026-12-14' })

    await auditStep({ hollware: broad, memory }, { report, now: '2026-12-14T00:00:00.000Z' })
    await reportBy(client())
    await reportBy(broad)
    await reportBy(client(async () => 'one'))
    await auditStep(
      { hollware: client(async () => 'one'), memory },
      { report, now: '2026-12-14T00:00:00.000Z' },
    )
    await reportBy(client(async () => 'one'))

    expect(written.map((markdown) => markdown.includes('Broken.'))).toEqual([
      false,
      true,
      false,
      true,
    ])
  })

  it('writes its report to the stable version of a collection with versions', async () => {
    const { calls, hollware } = refusing(
      {
        describe_site: {
          site: {
            key: 'docs',
            collections: [{ name: 'reports', contentVersions: { aliases: { stable: '2.x' } } }],
          },
        },
        content_stats: { outcome: 'ok', pages: [] },
        create_draft: { outcome: 'saved' },
      },
      () => false,
    )

    await writeReport(
      { hollware, memory: mapMemory() },
      { report: { collection: 'reports', locale: 'en' }, day: '2026-12-14' },
    )
    const inputOf = (tool: string) =>
      JSON.parse((calls.find((call) => call.startsWith(tool)) ?? '').slice(tool.length + 1))

    expect(inputOf('get_entry')).toEqual({
      collection: 'reports',
      locale: 'en',
      slug: 'audit-2026-12-14',
      contentVersion: '2.x',
    })
    expect(inputOf('create_draft')).toMatchObject({
      slug: 'audit-2026-12-14',
      contentVersion: '2.x',
    })
  })

  it('says how many of the entries it listed it read, and never Nothing for the rest', async () => {
    const { calls, hollware } = refusing(
      {
        describe_site: { site: { key: 'docs', collections: [{ name: 'blog' }, { name: 'help' }] } },
        list_entries: {
          entries: [
            { id: 'ent_1', locale: 'en', slug: 'one' },
            { id: 'ent_1', locale: 'en', slug: 'two' },
          ],
          nextCursor: null,
        },
        get_entry: { entry: { id: 'ent_1', markdown: '# One' } },
        validate: { verdict: { errors: [] } },
        content_stats: { outcome: 'unavailable', fix: 'Connect one.' },
        update_draft: { outcome: 'unchanged' },
      },
      () => false,
    )
    const report = { collection: 'reports', locale: 'en' }
    const memory = mapMemory()
    const step = (now: string, perRun: number) =>
      auditStep({ hollware, memory }, { report, now, perRun })
    const sections = async (day: string) => {
      await writeReport({ hollware, memory }, { report, day })
      const call = calls.at(-1) ?? ''
      const markdown = String(
        Reflect.get(JSON.parse(call.slice('update_draft '.length)), 'markdown'),
      )
      return markdown.split('\n## ').slice(1)
    }

    await step('2026-12-14T00:00:00.000Z', 1)
    const partial = await sections('2026-12-14')
    await step('2026-12-20T00:00:00.000Z', 3)
    const whole = await sections('2026-12-20')
    const later = await sections('2026-12-24')

    expect(partial).toEqual([
      'Read a lot, updated long ago\n\nNot checked: the statistics of the site are unavailable.\n',
      'Published, and failing the contracts now\n\nNothing in what this audit read.\n',
      'What this audit read\n\nChecked: blog (1 of the 2 entries listed), help (0 of the 2 entries listed).\n',
    ])
    expect(whole.slice(1)).toEqual([
      'Published, and failing the contracts now\n\nNothing.\n',
      'What this audit read\n\nChecked: blog (2 of the 2 entries listed), help (2 of the 2 entries listed).\n',
    ])
    expect(later[2]).toBe(
      'What this audit read\n\nChecked: blog (1 of the 2 entries listed), help (2 of the 2 entries listed).\n',
    )
  })

  it('says the contracts were not checked when no step left anything to report', async () => {
    const { calls, hollware } = refusing(
      {
        describe_site: { site: { key: 'docs', collections: [{ name: 'blog' }] } },
        list_entries: { entries: [{ id: 'ent_1', locale: 'en', slug: 'one' }], nextCursor: null },
        content_stats: { outcome: 'ok', pages: [] },
        create_draft: { outcome: 'saved' },
      },
      () => false,
    )

    await writeReport(
      { hollware, memory: mapMemory() },
      { report: { collection: 'reports', locale: 'en' }, day: '2026-12-14' },
    )
    const markdown = String(
      Reflect.get(JSON.parse((calls.at(-1) ?? '').slice('create_draft '.length)), 'markdown'),
    )

    expect(calls.find((call) => call.startsWith('get_entry'))).toBe(
      'get_entry {"collection":"reports","locale":"en","slug":"audit-2026-12-14"}',
    )
    expect(markdown.split('\n## ').slice(1)).toEqual([
      'Read a lot, updated long ago\n\nNothing.\n',
      'Published, and failing the contracts now\n\nNot checked.\n',
      'What this audit read\n\nChecked: blog (0 of the 1 entries listed).\n',
    ])
  })

  it.each([
    [1, 'Checked: c0 (12 of the 300 entries listed, the most it lists).', 28],
    [9, 'c8 (0 of the 200 entries listed, the most it lists).', 43],
    [30, 'c29 (0 of the 100 entries listed, the most it lists).', 49],
  ])(
    'keeps a step over %i large collections within fifty calls, and says the most it lists of each',
    async (count, said, most) => {
      const { calls, hollware } = refusing(
        {
          describe_site: {
            site: {
              key: 'docs',
              collections: Array.from({ length: count }, (_, at) => ({ name: `c${at}` })),
            },
          },
          validate: { verdict: { errors: [] } },
          content_stats: { outcome: 'ok', pages: [] },
          update_draft: { outcome: 'saved' },
        },
        () => false,
      )
      const large: Hollware = {
        credential: async () => 'shared',
        call: async (tool, input) => {
          const answer = await hollware.call(tool, input)
          const page = Number(input['cursor'] ?? 0)
          return tool === 'list_entries'
            ? {
                entries: Array.from({ length: 100 }, (_, at) => ({
                  id: `${String(input['collection'])}-${page}-${at}`,
                  locale: 'en',
                  slug: `page-${page}-${at}`,
                })),
                nextCursor: String(page + 1),
              }
            : tool === 'get_entry'
              ? {
                  entry: {
                    id: `${String(input['collection'])}-${String(input['slug']).slice(5)}`,
                    markdown: '# A',
                  },
                }
              : answer
        },
      }
      const deps = { hollware: large, memory: mapMemory() }
      const report = { collection: 'reports', locale: 'en' }

      await auditStep(deps, { report, now: '2026-12-14T00:00:00.000Z' })
      const step = calls.length
      await writeReport(deps, { report, day: '2026-12-14' })

      expect(step).toBe(most)
      expect(calls.length - step).toBeLessThanOrEqual(50)
      expect(calls.at(-1)).toContain(said)
    },
  )

  it('leaves what was checked after its day out of a report', async () => {
    const { calls, hollware } = refusing(
      {
        describe_site: { site: { key: 'docs', collections: [{ name: 'blog' }] } },
        list_entries: { entries: [{ id: 'ent_1', locale: 'en', slug: 'one' }], nextCursor: null },
        get_entry: { entry: { id: 'ent_1', markdown: '# One' } },
        validate: {
          verdict: { errors: [{ severity: 'error', contract: 'links', message: 'Broken.' }] },
        },
        content_stats: { outcome: 'ok', pages: [] },
        update_draft: { outcome: 'saved' },
      },
      () => false,
    )
    const deps = { hollware, memory: mapMemory() }
    const report = { collection: 'reports', locale: 'en' }
    const reported = async (day: string) => {
      await writeReport(deps, { report, day })
      return (calls.at(-1) ?? '').includes('Broken.')
    }

    await auditStep(deps, { report, now: '2026-12-14T00:00:00.000Z' })

    expect([await reported('2026-12-13'), await reported('2026-12-14')]).toEqual([false, true])
  })

  it('says Not checked of an empty collection beside one it cannot read', async () => {
    const { calls, hollware } = refusing(
      {
        describe_site: {
          site: { key: 'docs', collections: [{ name: 'blog' }, { name: 'private' }] },
        },
        list_entries: { entries: [], nextCursor: null },
        content_stats: { outcome: 'ok', pages: [] },
        create_draft: { outcome: 'saved' },
      },
      (tool, input) => tool === 'list_entries' && input['collection'] === 'private',
    )

    await writeReport(
      { hollware, memory: mapMemory() },
      { report: { collection: 'reports', locale: 'en' }, day: '2026-12-14' },
    )

    expect(calls.at(-1)).toContain('failing the contracts now\\n\\nNot checked.\\n')
  })

  it.each([
    ['no entry', ['blog'], 'Nothing.'],
    ['an entry no step checked, beside an empty one', ['blog', 'docs'], 'Not checked.'],
  ])('says of collections that publish %s: %s', async (_, names, said) => {
    const calls: string[] = []
    const hollware: Hollware = {
      call: async (tool, input) => {
        calls.push(`${tool} ${JSON.stringify(input)}`)
        if (tool === 'describe_site') {
          return { site: { key: 'docs', collections: names.map((name) => ({ name })) } }
        }
        if (tool === 'list_entries' && input['collection'] === 'docs') {
          return { entries: [{ id: 'ent_1', locale: 'en', slug: 'one' }], nextCursor: null }
        }
        return tool === 'create_draft' ? { outcome: 'saved' } : {}
      },
    }
    const deps = { hollware, memory: mapMemory() }
    const report = { collection: 'reports', locale: 'en' }

    await auditStep(deps, { report, now: '2026-12-14T00:00:00.000Z', perRun: 0 })
    await writeReport(deps, { report, day: '2026-12-14' })
    const markdown = String(
      Reflect.get(JSON.parse((calls.at(-1) ?? '').slice('create_draft '.length)), 'markdown'),
    )

    expect(markdown.split('\n## ')[2]).toBe(`Published, and failing the contracts now\n\n${said}\n`)
  })

  it('says when it read all it lists of a collection that may hold more', async () => {
    const { calls, hollware } = refusing(
      {
        describe_site: { site: { key: 'docs', collections: [{ name: 'blog' }] } },
        get_entry: { entry: { id: 'ent_1', markdown: '# One' } },
        validate: { verdict: { errors: [] } },
        content_stats: { outcome: 'ok', pages: [] },
        update_draft: { outcome: 'saved' },
      },
      () => false,
    )

    let page = 0
    const paged: Hollware = {
      call: async (tool, input) => {
        if (tool !== 'list_entries') return hollware.call(tool, input)
        page = input['cursor'] === undefined ? 1 : page + 1
        const entries = Array.from({ length: 100 }, (_, at) => ({
          id: 'ent_1',
          locale: 'en',
          slug: `page-${page}-${at}`,
        }))
        return { entries, nextCursor: 'more' }
      },
    }

    await audit(
      { hollware: paged },
      { report: { collection: 'reports', locale: 'en' }, day: '2026-12-14' },
    )
    const markdown = String(
      Reflect.get(JSON.parse((calls.at(-1) ?? '').slice('update_draft '.length)), 'markdown'),
    )

    expect(markdown.split('\n## ').slice(2)).toEqual([
      'Published, and failing the contracts now\n\nNothing in what this audit read.\n',
      'What this audit read\n\nChecked: blog (300 of the 300 entries listed, the most it lists).\n',
    ])
  })

  it('still fails on a refusal of any other kind', async () => {
    const { hollware } = refusing(
      { describe_site: { site: { collections: [{ name: 'blog' }] } } },
      (tool) => tool === 'list_entries',
    )
    const other: Hollware = {
      call: (tool, input) =>
        tool === 'list_entries'
          ? Promise.reject(new Refused('rate_limited', 'Slow down.'))
          : hollware.call(tool, input),
    }

    const failed = await audit(
      { hollware: other },
      { report: { collection: 'reports', locale: 'en' }, day: '2026-12-14' },
    ).then(
      () => null,
      (error: unknown) => (error instanceof Refused ? error.code : String(error)),
    )

    expect(failed).toBe('rate_limited')
  })
})
