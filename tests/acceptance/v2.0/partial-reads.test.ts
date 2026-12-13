import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { createPlaygroundHarness, SITE_KEY } from '../v0.1/support/harness.ts'
import { entryNamed, expectOutcome, field, openSite, seenOf, type Site } from './support/site.ts'

const HOW_IT_WORKS =
  '## How it works\n\n1. The writer saves a draft.\n2. The contracts check it and return a verdict.\n3. A publish makes the page public.\n\n```ts\nconst verdict = await validate(markdown)\n```\n\n![A diagram of the flow](/images/edge-caching-basics.png)\n'

const CHANGED =
  '## How it works\n\n1. The writer saves a draft.\n2. The contracts check it.\n3. A person puts it live.\n'

const KEY = { collection: 'blog', locale: 'en', slug: 'edge-caching-basics' } as const

interface Outlined {
  readonly id: string
  readonly heading: string | null
  readonly hash: string
}

function outlineOf(answer: unknown): Outlined[] {
  const sections = field(answer, 'entry', 'sections')
  return (Array.isArray(sections) ? sections : []).map((section: unknown) => {
    const heading = field(section, 'heading')
    return {
      id: String(field(section, 'id')),
      heading: typeof heading === 'string' ? heading : null,
      hash: String(field(section, 'hash')),
    }
  })
}

describe(`AC-2.0-20: an agent reads and changes one section, and a site reads that section of the release that put it live`, () => {
  const server = createPlaygroundHarness()
  let site: Site

  beforeAll(async () => {
    site = await openSite(server)
  })

  afterAll(async () => {
    await server.close()
  })

  it('reads the outline and one section over MCP, changes it alone, and serves it over RPC and HTTP with its release', async () => {
    const opened = await site.agent.call('create_changeset', { title: 'One section' })
    const changeset = String(field(opened.output, 'changeset', 'id'))
    const { id } = await entryNamed(site.agent, 'blog', 'en', 'edge-caching-basics', changeset)
    const outline = outlineOf(
      (await site.agent.call('get_entry', { ...KEY, changeset, outline: true })).output,
    )
    const target = outline.find(({ heading }) => heading === 'How it works')
    if (target === undefined) throw new Error(`no section: ${JSON.stringify(outline)}`)
    const before = await site.agent.call('get_entry', {
      ...KEY,
      changeset,
      sections: [target.id],
    })
    expectOutcome(
      await site.agent.call('update_section', {
        id,
        section: target.id,
        hash: target.hash,
        markdown: CHANGED,
        changeset,
      }),
      'saved',
    )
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
    const release = field(activated, 'release', 'id')
    const rpc = await site.rpc()
    const overRpc = await rpc.getEntry(SITE_KEY, 'blog', 'edge-caching-basics', 'en', {
      sections: [target.id],
    })
    const rpcOutline = await rpc.getEntry(SITE_KEY, 'blog', 'edge-caching-basics', 'en', {
      outline: true,
    })
    const overHttp = await site.person.get(
      `/v1/blog/en/edge-caching-basics?sections=${target.id}&formats=markdown`,
    )

    expect([
      outline.map(({ heading }) => heading),
      field(before.output, 'entry', 'markdown'),
      field(before.output, 'entry', 'frontmatter', 'title'),
      activated['outcome'],
      String(release).startsWith('rel_'),
    ]).toEqual([
      [null, 'Edge caching basics', 'Why it matters', 'How it works'],
      HOW_IT_WORKS,
      'Edge caching basics',
      'activated',
      true,
    ])
    expect([
      overRpc.release,
      overRpc.entry?.markdown,
      outlineOf(rpcOutline).map(({ id: section }) => section),
      field(overHttp, 'status'),
      field(overHttp, 'body', 'release'),
      field(overHttp, 'body', 'entry', 'markdown'),
    ]).toEqual([release, CHANGED, outline.map(({ id: section }) => section), 200, release, CHANGED])
  })
})
