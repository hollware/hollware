import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { contentFixture } from '../../../../tests/fixtures/content.ts'
import {
  agentWith,
  createDraft,
  migrate,
  moveHelpEntry,
  previewTokenFor,
  publishHelpTree,
  publishNew,
  seedOwnerToken,
} from './support.ts'
import { changesetPreviewSuite } from './changeset-preview.ts'
import { createReactRouterHarness, REACT_ROUTER_WORKER, reactRouterFetch } from './workers.ts'

const MANUAL = { redirect: 'manual' } as const
const CLEARED = 'hollware_preview=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'

function cookie(token: string) {
  return { headers: { cookie: `hollware_preview=${token}` } }
}

let draftId = ''
let publishedId = ''
let helpAgent: ReturnType<typeof agentWith> | undefined

const server = createReactRouterHarness()

beforeAll(async () => {
  await server.listen()
  await migrate(server)
  const agent = agentWith(server, await seedOwnerToken(server))
  helpAgent = agent
  await publishHelpTree(agent)
  publishedId = await publishNew(agent, {
    locale: 'en',
    slug: 'from-draft-to-published',
    markdown: contentFixture('blog/en/from-draft-to-published.md'),
  })
  draftId = (
    await createDraft(agent, {
      locale: 'en',
      slug: 'markdown-as-source-of-truth',
      markdown: contentFixture('blog/en/markdown-as-source-of-truth.md'),
    })
  ).id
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

  it('exchanges the preview link for a cookie and a redirect to the same URL without it', async () => {
    const path = '/blog/markdown-as-source-of-truth'
    const token = await previewTokenFor(draftId)

    const answer = await reactRouterFetch(
      server,
      `${path}?a=1&hollware-preview=${token}&b=2`,
      MANUAL,
    )

    expect(answer.status).toBe(303)
    expect(answer.headers.get('location')).toMatch(
      new RegExp(`^${path}\\?a=1&b=2&hollware-view=[A-Za-z0-9_-]{12}$`),
    )
    expect(answer.headers.get('set-cookie')).toBe(
      `hollware_preview=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600`,
    )
    expect(answer.headers.get('cache-control')).toBe('no-store')
    expect(answer.headers.get('referrer-policy')).toBe('no-referrer')
  })

  it('sets no cookie for a value that is not shaped like a token, and redirects anyway', async () => {
    const path = '/blog/markdown-as-source-of-truth'

    const answer = await reactRouterFetch(
      server,
      `${path}?hollware-preview=hw_prv_nonsense`,
      MANUAL,
    )

    expect(answer.status).toBe(303)
    expect(answer.headers.get('location')).toBe(path)
    expect(answer.headers.get('set-cookie')).toBeNull()
  })

  it('serves a draft with the cookie of that entry, and never keeps the page', async () => {
    const path = '/blog/markdown-as-source-of-truth'
    const token = await previewTokenFor(draftId)

    const without = await reactRouterFetch(server, path)
    const previewed = await reactRouterFetch(server, path, cookie(token))
    const html = await previewed.text()

    expect(without.status).toBe(404)
    expect(previewed.status).toBe(200)
    expect(html).toContain('<title>Markdown as the source of truth</title>')
    expect(previewed.headers.get('cache-control')).toBe('no-store')
    expect(previewed.headers.get('set-cookie')).toBeNull()
  })

  it('does not show the draft for a token that is expired, forged or for another entry, and clears the cookie only when Hollware says it is no good', async () => {
    const path = '/blog/markdown-as-source-of-truth'
    const tokens = [
      await previewTokenFor(draftId, { ageSeconds: 3601 }),
      await previewTokenFor(draftId, { secret: 'x'.repeat(40) }),
      await previewTokenFor(publishedId),
      'hw_prv_nonsense',
    ]

    const answers = await Promise.all(
      tokens.map((token) => reactRouterFetch(server, path, cookie(token))),
    )
    const bodies = await Promise.all(answers.map((answer) => answer.text()))

    expect(answers.map((answer) => answer.status)).toEqual([404, 404, 404, 404])
    expect(bodies.some((body) => body.includes('Markdown as the source of truth'))).toBe(false)
    expect(answers.map((answer) => answer.headers.get('set-cookie'))).toEqual([
      CLEARED,
      CLEARED,
      null,
      null,
    ])
    expect(answers.slice(0, 3).map((answer) => answer.headers.get('cache-control'))).toEqual([
      'no-store',
      'no-store',
      'no-store',
    ])
  })

  it('answers another entry with its published version for the token of a draft, and keeps nothing', async () => {
    const path = '/blog/from-draft-to-published'
    const token = await previewTokenFor(draftId)

    const answer = await reactRouterFetch(server, path, cookie(token))

    expect(answer.status).toBe(200)
    expect(await answer.text()).toContain('From draft to published')
    expect(answer.headers.get('cache-control')).toBe('no-store')
  })

  it('keeps Hollware’s server helpers out of the browser bundle', () => {
    const directory = fileURLToPath(
      new URL('../../../../examples/react-router-blog/build/client/assets/', import.meta.url),
    )
    const files = readdirSync(directory).filter((file) => file.endsWith('.js'))
    const bundle = files.map((file) => readFileSync(`${directory}${file}`, 'utf8')).join('\n')

    expect(files.length).toBeGreaterThan(0)
    expect(
      ['invalid_preview', 'hollware_preview', 'ZodError'].filter((s) => bundle.includes(s)),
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

describe('the preview of a ChangeSet on a React Router site', () => {
  changesetPreviewSuite({
    server,
    worker: REACT_ROUTER_WORKER,
    page: '/blog/from-draft-to-published',
    agent: () => helpAgent,
  })
})
