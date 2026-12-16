import { describe, expect, it } from 'vite-plus/test'

import { audit } from '../src/auditor.ts'
import {
  mcpHollware,
  Refused,
  type AllowedTool,
  type Hollware,
  type ToolOutput,
} from '../src/hollware.ts'
import { mapMemory } from '../src/memory.ts'
import type { Model } from '../src/model.ts'
import { refreshOutdated } from '../src/translator.ts'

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

  it('lets the auditor write its report without the statistics of the site, and past a collection it cannot list', async () => {
    const { calls, hollware } = bounded(
      {
        describe_site: { site: { collections: [{ name: 'private' }, { name: 'reports' }] } },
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

    expect([audited, calls.map((call) => call.split(' ')[0])]).toEqual([
      { findings: 0 },
      ['describe_site', 'list_entries', 'content_stats', 'get_entry', 'create_draft'],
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
