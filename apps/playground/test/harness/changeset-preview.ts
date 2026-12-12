import type { TestHarness } from 'wrangler'
import { expect, it } from 'vite-plus/test'

import { contentFixture } from '../../../../tests/fixtures/content.ts'
import { agentWith, ALL_SCOPES, changesetPreviewOf, seedOwnerToken, type Agent } from './support.ts'
import { SITE_URL } from './workers.ts'

const DEMO = 'https://demo.hollware.com'
const MANUAL = { redirect: 'manual' } as const
const SESSION =
  /^__Host-hollware-changeset=(hw_pvs_[^;]+); Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=(\d+)$/

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
}

function opening(origin: string) {
  return { method: 'POST', headers: { origin }, redirect: 'manual' } as const
}

export interface PreviewSite {
  readonly server: TestHarness
  readonly worker: string
  readonly page: string
  readonly agent: () => Agent | undefined
}

export function changesetPreviewSuite(site: PreviewSite): void {
  const { server, worker } = site
  const POST = site.page
  const onDemo = (
    path: string,
    init?: Parameters<ReturnType<TestHarness['getWorker']>['fetch']>[1],
  ) => server.getWorker(worker).fetch(`${DEMO}${path}`, init)
  const helpAgentOf = () => {
    const agent = site.agent()
    if (agent === undefined) throw new Error('beforeAll gave no agent')
    return agent
  }

  async function previewLink(title: string) {
    const { url, changeset } = await changesetPreviewOf(helpAgentOf(), {
      slug: 'from-draft-to-published',
      markdown: contentFixture('blog/en/from-draft-to-published.md').replace(
        '# From draft to published',
        `# ${title}`,
      ),
      path: POST,
    })
    return { link: `${url.pathname}${url.search}`, url, changeset }
  }

  it('opens its link with a POST, once, reads the site as the ChangeSet makes it, and never shows a public visit what it changes', async () => {
    const { link, url } = await previewLink('Changed in a ChangeSet')

    const shown = await onDemo(link, MANUAL)
    const opened = await onDemo(link, opening(DEMO))
    const again = await onDemo(link, opening(DEMO))
    const [, session = '', maxAge = '0'] =
      SESSION.exec(opened.headers.get('set-cookie') ?? '') ?? []
    const visitor = { headers: { cookie: `__Host-hollware-changeset=${session}` } }
    const previewed = await onDemo(POST, visitor)
    const listed = await onDemo('/', visitor)
    const visit = await onDemo(POST)
    const carried = await server.getWorker(worker).fetch(`${SITE_URL}${POST}`, {
      headers: { cookie: `__Host-hollware-changeset=${session}; hollware-changeset=${session}` },
    })

    expect(url.origin).toBe(DEMO)
    expect([
      shown.status,
      shown.headers.get('cache-control'),
      shown.headers.get('set-cookie'),
    ]).toEqual([200, 'private, no-store', null])
    expect(await shown.text()).toContain('<form method="post">')
    expect([opened.status, opened.headers.get('location')]).toEqual([303, POST])
    expect(Number(maxAge)).toBeGreaterThan(3500)
    expect(again.status).toBe(403)
    expect([previewed.status, previewed.headers.get('cache-control')]).toEqual([
      200,
      'private, no-store',
    ])
    expect(await previewed.text()).toMatch(/<h1[^>]*>Changed in a ChangeSet<\/h1>/)
    expect(listed.headers.get('cache-control')).toBe('private, no-store')
    expect(visit.headers.get('cache-control') ?? '').not.toContain('private')
    expect(await visit.text()).not.toContain('Changed in a ChangeSet')
    expect(carried.status).toBe(404)
  })

  it('refuses its link opened on another origin, posted from another origin, or made for another site', async () => {
    const { link } = await previewLink('Seen on its origin only')
    const docs = agentWith(server, await seedOwnerToken(server, ALL_SCOPES, 'docs'))
    const other = await docs.call('create_changeset', { title: 'Docs' })
    const otherId = field(other.output['changeset'], 'id')
    const otherLink = new URL(
      String((await docs.call('preview_changeset', { id: otherId, path: POST })).output['url']),
    )

    const elsewhere = await server.getWorker(worker).fetch(`${SITE_URL}${link}`, opening(SITE_URL))
    const forged = await onDemo(link, opening('https://evil.example'))
    const foreign = await onDemo(`${otherLink.pathname}${otherLink.search}`, opening(DEMO))
    const opened = await onDemo(link, opening(DEMO))

    expect([elsewhere.status, forged.status, foreign.status, opened.status]).toEqual([
      403, 403, 403, 303,
    ])
    expect(foreign.headers.get('set-cookie')).toBe(
      '__Host-hollware-changeset=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0',
    )
  })

  it('ends the preview once the ChangeSet changes, and clears the cookie', async () => {
    const { link, changeset } = await previewLink('Before the change')
    const opened = await onDemo(link, opening(DEMO))
    const [, session = ''] = SESSION.exec(opened.headers.get('set-cookie') ?? '') ?? []
    const helpAgent = helpAgentOf()
    const read = await helpAgent.call('get_entry', {
      collection: 'blog',
      locale: 'en',
      slug: 'from-draft-to-published',
      changeset,
    })
    const entry = read.output['entry']
    await helpAgent.call('update_draft', {
      id: field(entry, 'id'),
      version: field(entry, 'version'),
      markdown: contentFixture('blog/en/from-draft-to-published.md'),
      changeset,
    })

    const stale = await onDemo(POST, {
      headers: { cookie: `__Host-hollware-changeset=${session}` },
    })

    expect(stale.status).toBe(404)
    expect(stale.headers.get('set-cookie')).toBe(
      '__Host-hollware-changeset=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0',
    )
  })
}
