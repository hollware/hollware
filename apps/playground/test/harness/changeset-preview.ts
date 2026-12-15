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
    const shownText = await shown.text()
    const opened = await onDemo(link, opening(DEMO))
    const again = await onDemo(link, opening(DEMO))
    const [, session = '', maxAge = '0'] =
      SESSION.exec(opened.headers.get('set-cookie') ?? '') ?? []
    const visitor = { headers: { cookie: `__Host-hollware-changeset=${session}` } }
    const previewed = await onDemo(POST, visitor)
    const previewedText = await previewed.text()
    const listed = await onDemo('/', visitor)
    const visit = await onDemo(POST)
    const visitText = await visit.text()
    const carried = await server.getWorker(worker).fetch(`${SITE_URL}${POST}`, {
      headers: { cookie: `__Host-hollware-changeset=${session}; hollware-changeset=${session}` },
    })

    expect(url.origin).toBe(DEMO)
    expect([
      shown.status,
      shown.headers.get('cache-control'),
      shown.headers.get('set-cookie'),
    ]).toEqual([200, 'private, no-store', null])
    expect(shownText).toContain('<form method="post">')
    expect(opened.status).toBe(303)
    expect(opened.headers.get('location')?.replace(/[A-Za-z0-9_-]{12}$/, '<nonce>')).toBe(
      `${POST}?hollware-view=<nonce>`,
    )
    expect(Number(maxAge)).toBeGreaterThan(3500)
    expect(again.status).toBe(403)
    expect([previewed.status, previewed.headers.get('cache-control')]).toEqual([
      200,
      'private, no-store',
    ])
    expect(previewedText).toMatch(/<h1[^>]*>Changed in a ChangeSet<\/h1>/)
    expect(listed.headers.get('cache-control')).toBe('private, no-store')
    expect(visit.headers.get('cache-control') ?? '').not.toContain('private')
    expect(visitText).not.toContain('Changed in a ChangeSet')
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

  it('opens the link of the draft of an entry in the frame of the admin: no cookie, the session in the URL, and the draft over the published site', async () => {
    const agent = helpAgentOf()
    const slug = `framed-${worker}`
    const created = await agent.call('create_draft', {
      collection: 'blog',
      locale: 'en',
      slug,
      markdown: contentFixture('blog/en/from-draft-to-published.md')
        .replace('translationGroup: publishing-flow\n', '')
        .replace('# From draft to published', '# Framed in the admin'),
    })
    const made = await agent.call('preview_entry', { id: field(created.output['entry'], 'id') })
    const ticket = new URL(String(made.output['url'])).searchParams.get('hollware-preview')
    const path = POST.replace('from-draft-to-published', slug)

    const posted = await onDemo(
      `${path}?hollware-preview=${ticket}&hollware-embed=1`,
      opening(DEMO),
    )
    const location = posted.headers.get('location') ?? ''
    const framed = await onDemo(location)
    const visit = await onDemo(path)

    expect([posted.status, posted.headers.get('set-cookie')]).toEqual([303, null])
    expect(location.startsWith(`${path}?hollware-embed=1&hollware-session=hw_pvs_`)).toBe(true)
    expect([
      framed.status,
      framed.headers.get('cache-control'),
      framed.headers.get('referrer-policy'),
      framed.headers.get('set-cookie'),
    ]).toEqual([200, 'private, no-store', 'no-referrer', null])
    const html = await framed.text()
    expect(html).toMatch(/<h1[^>]*>Framed in the admin<\/h1>/)
    expect(html).not.toContain(location.slice(location.indexOf('hw_pvs_')))
    expect(visit.status).toBe(404)
  })
}
