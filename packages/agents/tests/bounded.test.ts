import { describe, expect, it } from 'vite-plus/test'

import { audit, auditStep, writeReport } from '../src/auditor.ts'
import {
  mcpHollware,
  Refused,
  type AllowedTool,
  type Hollware,
  type ToolOutput,
} from '../src/hollware.ts'
import { mapMemory } from '../src/memory.ts'
import type { Model } from '../src/model.ts'
import { refreshOutdated, translateMissing } from '../src/translator.ts'

const REFUSAL = {
  code: 'insufficient_scope',
  message: 'This grant reaches only the entries of its collections (blog).',
  fix: 'Ask a person of the admin for a grant that reaches them.',
}

function bounded(
  outputs: Partial<Record<AllowedTool, ToolOutput>>,
  refuses: (tool: AllowedTool, input: Readonly<Record<string, unknown>>) => boolean,
) {
  const calls: string[] = []
  const hollware: Hollware = {
    call: async (tool: AllowedTool, input: Readonly<Record<string, unknown>>) => {
      calls.push(`${tool} ${JSON.stringify(input)}`)
      if (refuses(tool, input)) throw new Refused(REFUSAL.code, REFUSAL.message)
      return outputs[tool] ?? {}
    },
  }
  return { calls, hollware }
}

const model: Model = async () => {
  throw new Error('no model call expected')
}

describe('a credential bound to some collections', () => {
  it('reads Hollware’s refusal over MCP as a refusal, with its code', async () => {
    const hollware = mcpHollware({
      url: 'https://cms.example.com',
      token: 'hw_agt_bounded',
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
      'Hollware refused content_stats (insufficient_scope): This grant reaches only the entries of its collections (blog).',
    ])
  })

  it('lets the translator go on past a collection the credential cannot list', async () => {
    const { calls, hollware } = bounded(
      {
        describe_site: {
          site: {
            locales: ['es', 'en'],
            defaultLocale: 'es',
            collections: [
              { name: 'private', translationGroupField: 'group' },
              { name: 'blog', translationGroupField: 'group' },
            ],
          },
        },
        list_entries: { entries: [], nextCursor: null },
      },
      (tool, input) => tool === 'list_entries' && input['collection'] === 'private',
    )

    const refreshed = await refreshOutdated({ hollware, model, memory: mapMemory() })

    expect([refreshed, calls.filter((call) => call.startsWith('list_entries'))]).toEqual([
      { refreshed: 0, sentToReview: 0 },
      [
        'list_entries {"collection":"private","locale":"es","limit":100}',
        'list_entries {"collection":"private","locale":"en","limit":100}',
        'list_entries {"collection":"blog","locale":"es","limit":100}',
        'list_entries {"collection":"blog","locale":"en","limit":100}',
      ],
    ])
  })

  it('says in its report what it could not read, and never Nothing for what it did not check', async () => {
    const { calls, hollware } = bounded(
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
        'content_stats',
        'get_entry',
        'create_draft',
      ],
    ])
    expect(markdown.split('\n## ').slice(1)).toEqual([
      'Read a lot, updated long ago\n\nNot checked: this credential cannot read the statistics of the site.\n',
      'Published, and failing the contracts now\n\nNothing in what this audit could read.\n',
      'What this audit read\n\nChecked: no collection.\nNot checked, as this credential cannot read them: private.\n',
    ])
  })

  it('keeps out of a report what an audit found once that its credential can no longer read', async () => {
    const memory = mapMemory()
    const outputs = (reachable: readonly string[]) =>
      bounded(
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
          create_draft: { outcome: 'saved' },
        },
        (tool, input) =>
          tool === 'list_entries' && !reachable.includes(String(input['collection'])),
      )
    const listing = (collection: string) => ({
      entries: [{ locale: 'en', slug: `${collection}-page` }],
      nextCursor: null,
    })
    const broad = outputs(['blog', 'private'])
    const narrow = outputs(['blog'])
    const answering = (base: Hollware): Hollware => ({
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
      bounded(
        {
          describe_site: { site: { key, collections: [{ name: 'blog' }] } },
          list_entries: { entries: [{ locale: 'en', slug: 'page' }], nextCursor: null },
          get_entry: { entry: { id: 'ent_1', markdown: '# One' } },
          validate: {
            verdict: {
              errors: failing ? [{ severity: 'error', contract: 'links', message: 'Broken.' }] : [],
            },
          },
          content_stats: { pages: [] },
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

  it('drafts no translation into a locale the credential cannot list', async () => {
    const { calls, hollware } = bounded(
      {
        describe_site: {
          site: {
            locales: ['es', 'en'],
            defaultLocale: 'en',
            collections: [{ name: 'blog', translationGroupField: 'group' }],
          },
        },
        list_entries: {
          entries: [{ id: 'ent_en', slug: 'hello', status: 'published', translationGroup: 'g' }],
          nextCursor: null,
        },
      },
      (tool, input) => tool === 'list_entries' && input['locale'] === 'es',
    )

    const missing = await translateMissing({ hollware, model, memory: mapMemory() })

    expect([missing, calls.map((call) => call.split(' ')[0])]).toEqual([
      { drafted: 0, sentToReview: 0 },
      ['describe_site', 'list_entries', 'list_entries'],
    ])
  })

  it('refreshes past a translation whose comparison the credential cannot read', async () => {
    const { calls, hollware } = bounded(
      {
        describe_site: {
          site: {
            locales: ['en'],
            defaultLocale: 'en',
            collections: [{ name: 'blog', translationGroupField: 'group' }],
          },
        },
        list_entries: {
          entries: [
            { id: 'ent_hidden', translationOutdated: true },
            { id: 'ent_seen', translationOutdated: true },
          ],
          nextCursor: null,
        },
        compare_translation: { aligned: true },
      },
      (tool, input) => tool === 'compare_translation' && input['id'] === 'ent_hidden',
    )

    const refreshed = await refreshOutdated({ hollware, model, memory: mapMemory() })

    expect([refreshed, calls.filter((call) => call.startsWith('compare_translation'))]).toEqual([
      { refreshed: 0, sentToReview: 0 },
      ['compare_translation {"id":"ent_hidden"}', 'compare_translation {"id":"ent_seen"}'],
    ])
  })

  it('still fails on a refusal of any other kind', async () => {
    const { hollware } = bounded(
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
