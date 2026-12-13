import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { contentFixture } from '../../fixtures/content.ts'
import {
  createPlaygroundHarness,
  HOLLWARE_URL,
  seedOwnerToken,
  type Agent,
} from '../v0.1/support/harness.ts'
import {
  cron,
  entryNamed,
  eventually,
  expectOutcome,
  field,
  openSite,
  type Site,
} from './support/site.ts'

const TAGGED = { tags: { contains: 'markdown' } }

function slugsOf(answer: unknown): string[] {
  const entries = field(answer, 'entries')
  return (Array.isArray(entries) ? entries : []).map((entry: unknown) =>
    String(field(entry, 'slug')),
  )
}

async function changesetLink(agent: Agent): Promise<URL> {
  const opened = await agent.call('create_changeset', { title: 'Tag and date a post' })
  const changeset = String(field(opened.output, 'changeset', 'id'))
  const entry = await entryNamed(agent, 'blog', 'en', 'edge-caching-basics', changeset)
  expectOutcome(
    await agent.call('update_draft', {
      ...entry,
      changeset,
      markdown: contentFixture('blog/en/edge-caching-basics.md')
        .replace('  - cms\n', '  - cms\n  - markdown\n')
        .replace('date: 2026-09-01', 'date: 2026-10-01'),
    }),
    'saved',
  )
  const link = await agent.call('preview_changeset', {
    id: changeset,
    path: '/en/blog/edge-caching-basics/',
  })
  return new URL(String(link.output['url']))
}

describe('AC-2.0-24: where and orderBy in the preview of a ChangeSet read what it would publish, before the cron fills the index and after', () => {
  const server = createPlaygroundHarness()
  let site: Site
  let token: string

  beforeAll(async () => {
    site = await openSite(server)
    token = await seedOwnerToken(server)
  })

  afterAll(async () => {
    await server.close()
  })

  it('filters and orders the preview by the values of the ChangeSet over what is published, over HTTP', async () => {
    const url = await changesetLink(site.agent)
    const redeemed = await server.fetch(`${HOLLWARE_URL}/v1/preview/redeem`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ticket: url.searchParams.get('hollware-preview'),
        origin: url.origin,
      }),
    })
    const session = String(field(await redeemed.json(), 'session'))
    const read = async (preview: boolean) => {
      const query = `where=${encodeURIComponent(JSON.stringify(TAGGED))}&orderBy=date&direction=asc`
      const answer = await server.fetch(`${HOLLWARE_URL}/v1/blog?locale=en&${query}`, {
        headers: {
          authorization: `Bearer ${token}`,
          ...(preview
            ? { 'hollware-preview-session': session, 'hollware-preview-origin': url.origin }
            : {}),
        },
      })
      return [answer.status, slugsOf(await answer.json())]
    }

    const unfilled = [await read(true), await read(false)]
    await cron(server)
    const published = await eventually(
      () => read(false),
      ([status]) => status === 200,
    )
    const filled = [await read(true), published]

    const previewed = [
      200,
      ['markdown-as-source-of-truth', 'from-draft-to-published', 'edge-caching-basics'],
    ]
    expect(unfilled).toEqual([previewed, [503, []]])
    expect(filled).toEqual([
      previewed,
      [200, ['markdown-as-source-of-truth', 'from-draft-to-published']],
    ])
  })
})
