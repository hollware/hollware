import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { contentFixture } from '../../fixtures/content.ts'
import { createPlaygroundHarness, SITE_KEY } from '../v0.1/support/harness.ts'
import {
  cron,
  entryNamed,
  eventually,
  expectOutcome,
  field,
  openSite,
  seenOf,
  type Site,
} from './support/site.ts'

const TAGGED = { tags: { contains: 'markdown' } }

const MARKDOWN_POSTS = ['from-draft-to-published', 'markdown-as-source-of-truth']

function slugsOf(answer: unknown): string[] {
  const entries = field(answer, 'entries')
  return (Array.isArray(entries) ? entries : []).map((entry: unknown) =>
    String(field(entry, 'slug')),
  )
}

describe(`AC-2.0-21: where reads what the site publishes by its indexed fields, the same over MCP, RPC and HTTP, and follows a ChangeSet live and its rollback`, () => {
  const server = createPlaygroundHarness()
  let site: Site

  const everywhere = async () => {
    const overMcp = await site.agent.call('list_entries', {
      collection: 'blog',
      locale: 'en',
      published: true,
      where: TAGGED,
    })
    const overRpc = await (
      await site.rpc()
    ).listEntries(SITE_KEY, 'blog', { locale: 'en', where: TAGGED })
    const overHttp = await site.person.get(
      `/v1/blog?locale=en&where=${encodeURIComponent(JSON.stringify(TAGGED))}`,
    )
    return [
      slugsOf(overMcp.output).toSorted(),
      slugsOf(overRpc).toSorted(),
      slugsOf(field(overHttp, 'body')).toSorted(),
    ]
  }

  beforeAll(async () => {
    site = await openSite(server)
  })

  afterAll(async () => {
    await server.close()
  })

  it('answers unavailable until the cron fills the index, then filters alike on every surface through an activation and a rollback', async () => {
    const before = await site.agent.call('list_entries', {
      collection: 'blog',
      published: true,
      where: TAGGED,
    })
    await cron(server)
    const filled = await eventually(everywhere, (read) => read[0]?.length === 2)

    const opened = await site.agent.call('create_changeset', { title: 'Tag a post' })
    const changeset = String(field(opened.output, 'changeset', 'id'))
    const entry = await entryNamed(site.agent, 'blog', 'en', 'edge-caching-basics', changeset)
    expectOutcome(
      await site.agent.call('update_draft', {
        ...entry,
        changeset,
        markdown: contentFixture('blog/en/edge-caching-basics.md').replace(
          '  - cms\n',
          '  - cms\n  - markdown\n',
        ),
      }),
      'saved',
    )
    const drafted = await everywhere()
    const asked = await site.agent.call('request_review', { changeset })
    await site.person.call('approve_review', {
      id: field(asked.output, 'changesetReview', 'id'),
      seen: await seenOf(site.agent, changeset),
    })
    const generation = field(
      (await site.agent.call('get_changeset', { id: changeset })).output,
      'changeset',
      'generation',
    )
    const activated = await site.person.call('activate_changeset', { id: changeset, generation })
    const live = await everywhere()
    const listed = await site.agent.call('list_releases', {})
    const current = Array.isArray(listed.output['releases']) ? listed.output['releases'][0] : null
    const back = await site.person.call('rollback_release', {
      id: field(current, 'previousId'),
      seen: listed.output['base'],
    })
    const rolledBack = await everywhere()

    expect([before.isError, before.output['code']]).toEqual([true, 'unavailable'])
    expect([filled, drafted]).toEqual([
      [MARKDOWN_POSTS, MARKDOWN_POSTS, MARKDOWN_POSTS],
      [MARKDOWN_POSTS, MARKDOWN_POSTS, MARKDOWN_POSTS],
    ])
    const withTagged = ['edge-caching-basics', ...MARKDOWN_POSTS]
    expect([activated['outcome'], live, back['outcome'], rolledBack]).toEqual([
      'activated',
      [withTagged, withTagged, withTagged],
      'rolled_back',
      [MARKDOWN_POSTS, MARKDOWN_POSTS, MARKDOWN_POSTS],
    ])
  })
})
