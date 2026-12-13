import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { contentFixture } from '../../../../tests/fixtures/content.ts'
import {
  agentWith,
  createDraft,
  migrate,
  moveHelpEntry,
  publishHelpTree,
  publishNew,
  seedOwnerToken,
  type Agent,
} from './support.ts'
import { changesetPreviewSuite } from './changeset-preview.ts'
import { sectionsSuite } from './sections.ts'
import { ASTRO_WORKER, astroFetch, createAstroHarness } from './workers.ts'

const MANUAL = { redirect: 'manual' } as const

let helpAgent: Agent | undefined

const server = createAstroHarness()

beforeAll(async () => {
  await server.listen()
  await migrate(server)
  const agent = agentWith(server, await seedOwnerToken(server))
  helpAgent = agent
  await publishHelpTree(agent)
  await publishNew(agent, {
    locale: 'en',
    slug: 'from-draft-to-published',
    markdown: contentFixture('blog/en/from-draft-to-published.md'),
  })
  await createDraft(agent, {
    locale: 'en',
    slug: 'markdown-as-source-of-truth',
    markdown: contentFixture('blog/en/markdown-as-source-of-truth.md'),
  })
})

afterAll(async () => {
  await server.close()
})

describe('an Astro site with @hollware/astro', () => {
  it('renders a published entry from its document, its callout as a component of the site', async () => {
    const page = await astroFetch(server, '/blog/from-draft-to-published/')
    const html = await page.text()

    expect(page.status).toBe(200)
    expect(html).toContain('<title>From draft to published</title>')
    expect(html).toContain('<meta name="generator" content="Hollware">')
    expect(html).toMatch(/<h1 id="from-draft-to-published"[^>]*>From draft to published<\/h1>/)
    expect(html).toContain('<h2 id="why-it-matters"')
    expect(html).toContain('<strong>fast reads</strong>')
    expect(html).toMatch(
      /<aside class="callout" data-type="tip"[^>]*>\s*(<p>)?Keep the slug short: it becomes part of the public path\.(<\/p>)?\s*<\/aside>/,
    )
  })

  it('lists the published entries, and not the draft', async () => {
    const html = await (await astroFetch(server, '/')).text()

    expect(html).toContain('href="/blog/from-draft-to-published/"')
    expect(html).toContain('From draft to published</a>')
    expect(html).not.toContain('markdown-as-source-of-truth')
  })

  it('answers a draft and an entry that does not exist with a 404', async () => {
    const draft = await astroFetch(server, '/blog/markdown-as-source-of-truth/')
    const missing = await astroFetch(server, '/blog/never-written/')

    expect([draft.status, missing.status]).toEqual([404, 404])
  })
})

describe('a help center of nested entries with @hollware/astro', () => {
  it('renders an entry three levels deep with its breadcrumbs and the tree open on its branch', async () => {
    const page = await astroFetch(server, '/ayuda/facturacion/pagos/reembolsos/')
    const html = await page.text()

    expect(page.status).toBe(200)
    expect(html).toMatch(/<h1[^>]*>Reembolsos<\/h1>/)
    const breadcrumbs = html.match(/<nav aria-label="Breadcrumbs">.*?<\/nav>/s)?.[0] ?? ''
    expect(breadcrumbs.match(/href="[^"]+"/g)).toEqual([
      'href="/ayuda/facturacion/"',
      'href="/ayuda/facturacion/pagos/"',
    ])
    expect(breadcrumbs).toMatch(/<span aria-current="page"[^>]*>Reembolsos<\/span>/)
    expect(html).toMatch(/<details open[^>]*><summary><a href="\/ayuda\/facturacion\/pagos\/"/)
    expect(html).toMatch(/<a href="\/ayuda\/facturacion\/pagos\/reembolsos\/" aria-current="page"/)
  })

  it('answers the old path of an entry whose parent moved with a 301 to where it is now', async () => {
    if (helpAgent === undefined) throw new Error('no agent')
    await moveHelpEntry(helpAgent, 'pagos', 'cuenta')

    const old = await astroFetch(server, '/ayuda/facturacion/pagos/reembolsos/', MANUAL)

    expect([old.status, old.headers.get('location')]).toEqual([
      301,
      '/ayuda/cuenta/pagos/reembolsos/',
    ])
  })
})

describe('the sections of a post', () => {
  sectionsSuite({
    fetch: (path) => astroFetch(server, path),
    page: '/blog/from-draft-to-published/',
    agent: () => helpAgent,
  })
})

describe('the preview of a ChangeSet on an Astro site', () => {
  changesetPreviewSuite({
    server,
    worker: ASTRO_WORKER,
    page: '/blog/from-draft-to-published/',
    agent: () => helpAgent,
  })
})
