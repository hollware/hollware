import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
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
} from './support.ts'
import { changesetPreviewSuite } from './changeset-preview.ts'
import { sectionsSuite } from './sections.ts'
import { createReactRouterHarness, REACT_ROUTER_WORKER, reactRouterFetch } from './workers.ts'

const MANUAL = { redirect: 'manual' } as const

let helpAgent: ReturnType<typeof agentWith> | undefined

const server = createReactRouterHarness()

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

describe('a React Router site with @hollware/react', () => {
  it('renders a published entry on the server from its document, a component as the site draws it', async () => {
    const page = await reactRouterFetch(server, '/blog/from-draft-to-published')
    const html = await page.text()

    expect(page.status).toBe(200)
    expect(html).toContain('<title>From draft to published</title>')
    expect(html).toContain('<meta name="generator" content="Hollware"/>')
    expect(html).toMatch(/<h1[^>]*>From draft to published<\/h1>/)
    expect(html).toMatch(/<h2[^>]*>Why it matters<\/h2>/)
    expect(html).toContain(
      '<aside class="callout callout-tip" data-callout="tip">Keep the slug short: it becomes part of the public path.</aside>',
    )
    expect(html).toContain('<script type="module"')
    expect(page.headers.get('cache-control')).not.toBe('no-store')
  })

  it('lists the published entries, and not the draft', async () => {
    const html = await (await reactRouterFetch(server, '/')).text()

    expect(html).toContain('href="/blog/from-draft-to-published"')
    expect(html).toContain('From draft to published</a>')
    expect(html).not.toContain('markdown-as-source-of-truth')
  })

  it('answers a draft and an entry that does not exist with a 404', async () => {
    const draft = await reactRouterFetch(server, '/blog/markdown-as-source-of-truth')
    const missing = await reactRouterFetch(server, '/blog/never-written')

    expect([draft.status, missing.status]).toEqual([404, 404])
    expect(await draft.text()).not.toContain('Markdown as the source of truth')
  })

  it('keeps Hollware’s server helpers out of the browser bundle', () => {
    const directory = fileURLToPath(
      new URL(
        '../../../../examples/react-router-blog/.cloudflare/output/v1/workers/default/assets/assets/',
        import.meta.url,
      ),
    )
    const files = readdirSync(directory).filter((file) => file.endsWith('.js'))
    const bundle = files.map((file) => readFileSync(`${directory}${file}`, 'utf8')).join('\n')

    expect(files.length).toBeGreaterThan(0)
    expect(
      ['invalid_preview', 'hollware-changeset', 'ZodError'].filter((s) => bundle.includes(s)),
    ).toEqual([])
  })
})

describe('a help center of nested entries with @hollware/react', () => {
  it('renders an entry three levels deep with its breadcrumbs and the tree open on its branch', async () => {
    const page = await reactRouterFetch(server, '/ayuda/facturacion/pagos/reembolsos/')
    const html = await page.text()

    expect(page.status).toBe(200)
    expect(html).toMatch(/<h1[^>]*>Reembolsos<\/h1>/)
    const breadcrumbs = html.match(/<nav aria-label="Breadcrumbs">.*?<\/nav>/)?.[0] ?? ''
    expect(breadcrumbs.replaceAll(/<a [^>]*href="([^"]+)"[^>]*>/g, '<a href="$1">')).toBe(
      '<nav aria-label="Breadcrumbs"><ol><li><a href="/ayuda/facturacion/">Facturación</a></li><li><a href="/ayuda/facturacion/pagos/">Pagos</a></li><li><span aria-current="page">Reembolsos</span></li></ol></nav>',
    )
    expect(html).toMatch(/<details open=""><summary><a [^>]*href="\/ayuda\/facturacion\/pagos\/"/)
    expect(html).toMatch(
      /<a [^>]*aria-current="page"[^>]*href="\/ayuda\/facturacion\/pagos\/reembolsos\/"|<a [^>]*href="\/ayuda\/facturacion\/pagos\/reembolsos\/"[^>]*aria-current="page"/,
    )
  })

  it('answers the old path of an entry whose parent moved with a 301 to where it is now', async () => {
    const agent = helpAgent
    if (agent === undefined) throw new Error('no agent')
    await moveHelpEntry(agent, 'pagos', 'cuenta')

    const old = await reactRouterFetch(server, '/ayuda/facturacion/pagos/reembolsos/', MANUAL)
    const missing = await reactRouterFetch(server, '/ayuda/cuenta/nada/')

    expect([old.status, old.headers.get('location')]).toEqual([
      301,
      '/ayuda/cuenta/pagos/reembolsos/',
    ])
    expect(missing.status).toBe(404)
  })
})

describe('the sections of a post', () => {
  sectionsSuite({
    fetch: (path) => reactRouterFetch(server, path),
    page: '/blog/from-draft-to-published',
    agent: () => helpAgent,
  })
})

describe('the preview of a ChangeSet on a React Router site', () => {
  changesetPreviewSuite({
    server,
    worker: REACT_ROUTER_WORKER,
    page: '/blog/from-draft-to-published',
    agent: () => helpAgent,
  })
})
