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
import {
  createNuxtHarness,
  NUXT_HOLLWARE_WEBHOOK_SECRET,
  NUXT_WORKER,
  nuxtFetch,
  SITE_URL,
} from './workers.ts'
import { EVENT_ID_HEADER, SIGNATURE_HEADER, signWebhook, TIMESTAMP_HEADER } from '@hollware/core'

const MANUAL = { redirect: 'manual' } as const

let helpAgent: Agent | undefined

const server = createNuxtHarness()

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

describe('a Nuxt site with @hollware/nuxt', () => {
  it('renders a published entry on the server, from its Comark document', async () => {
    const page = await nuxtFetch(server, '/en/blog/from-draft-to-published/')
    const html = await page.text()

    expect(page.status).toBe(200)
    expect(html).toContain('<title>From draft to published</title>')
    expect(html).toContain(
      '<meta name="description" content="The steps between a saved draft and a page that readers can open.">',
    )
    expect(html).toMatch(/<h1[^>]*>From draft to published<\/h1>/)
    expect(html).toMatch(/<h1 id="from-draft-to-published"[^>]*>From draft to published<\/h1>/)
    expect(html).toContain('<meta name="generator" content="Hollware">')
    expect(html).not.toContain('contractsHash')
    expect(html).not.toContain('lastPublication')
  })

  it('lists the published entries, and not the draft', async () => {
    const html = await (await nuxtFetch(server, '/en/')).text()

    expect(html).toMatch(/<html[^>]* lang="en"/)
    expect(html).toContain('<title>Blog · Hollware demo</title>')
    expect(html).toContain(
      '<meta name="description" content="This blog is a Nuxt site that reads Hollware over a service binding.',
    )
    expect(html).toContain('href="/en/blog/from-draft-to-published/"')
    expect(html).not.toContain('markdown-as-source-of-truth')
  })

  it('hands the browser nothing of the server: no binding, no token, no Hollware config', async () => {
    const html = await (await nuxtFetch(server, '/en/')).text()

    expect(html).not.toContain('binding:')
    expect(html).not.toContain('hollware:{')
  })

  it('tags each page with what it showed for the edge to keep, and never an error', async () => {
    const page = await nuxtFetch(server, '/en/')
    const route = await nuxtFetch(server, '/_hollware/entries/blog?locale=en')
    const missing = await nuxtFetch(server, '/en/blog/never-written/')

    const tags = (page.headers.get('cache-tag') ?? '').split(',')
    expect(tags).toContain('list:blog:en')
    expect(tags.filter((tag) => tag.startsWith('entry:ent_')).length).toBeGreaterThan(0)
    expect(page.headers.get('cloudflare-cdn-cache-control')).toBe(
      'max-age=31536000, stale-if-error=31536000',
    )
    expect(page.headers.get('cache-control')).toBe('public, max-age=0')
    expect((route.headers.get('cache-tag') ?? '').split(',')).toContain('list:blog:en')
    expect(missing.headers.get('cache-tag')).toBeNull()
  })

  it('takes a signed event of its site to invalidate, and refuses a bad signature or another site', async () => {
    const body = JSON.stringify({ id: 'evt_1', site: 'playground', cacheTags: ['list:blog:en'] })
    const send = async (secret: string, payload = body) => {
      const timestamp = Math.floor(Date.now() / 1000)
      return server.getWorker(NUXT_WORKER).fetch(`${SITE_URL}/_hollware/webhook`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [EVENT_ID_HEADER]: 'evt_1',
          [TIMESTAMP_HEADER]: String(timestamp),
          [SIGNATURE_HEADER]: await signWebhook(secret, timestamp, payload),
        },
        body: payload,
      })
    }

    const forged = await send(`whsec_${'6'.repeat(64)}`)
    const elsewhere = await send(
      NUXT_HOLLWARE_WEBHOOK_SECRET,
      JSON.stringify({ id: 'evt_2', site: 'docs', cacheTags: ['list:blog:en'] }),
    )
    const signed = await send(NUXT_HOLLWARE_WEBHOOK_SECRET)

    expect([forged.status, elsewhere.status]).toEqual([401, 401])
    expect([200, 501]).toContain(signed.status)
  })

  it('answers a draft and an entry that does not exist with a 404', async () => {
    const draft = await nuxtFetch(server, '/en/blog/markdown-as-source-of-truth/')
    const missing = await nuxtFetch(server, '/_hollware/entry/blog/en/never-written')

    expect([draft.status, missing.status]).toEqual([404, 404])
  })
})

describe('a help center of nested entries with @hollware/nuxt', () => {
  it('renders an entry three levels deep with its breadcrumbs and the tree open on its branch', async () => {
    const page = await nuxtFetch(server, '/ayuda/facturacion/pagos/reembolsos/')
    const html = await page.text()

    expect(page.status).toBe(200)
    expect(html).toMatch(/<h1[^>]*>Reembolsos<\/h1>/)
    const breadcrumbs = html.match(/<nav aria-label="Breadcrumbs">.*?<\/nav>/s)?.[0] ?? ''
    expect(breadcrumbs.match(/href="[^"]+"/g)).toEqual([
      'href="/ayuda/facturacion/"',
      'href="/ayuda/facturacion/pagos/"',
    ])
    expect(breadcrumbs).toContain('<span aria-current="page">Reembolsos</span>')
    expect(html).toMatch(/<details open[^>]*><summary><a [^>]*href="\/ayuda\/facturacion\/pagos\/"/)
    expect(html).toMatch(/<a aria-current="page" href="\/ayuda\/facturacion\/pagos\/reembolsos\/"/)
  })

  it('answers the old path of an entry whose parent moved with a 301 to where it is now', async () => {
    if (helpAgent === undefined) throw new Error('no agent')
    await moveHelpEntry(helpAgent, 'pagos', 'cuenta')

    const old = await nuxtFetch(server, '/ayuda/facturacion/pagos/reembolsos/', MANUAL)

    expect([old.status, old.headers.get('location')]).toEqual([
      301,
      '/ayuda/cuenta/pagos/reembolsos/',
    ])
  })
})

describe('a menu on a Nuxt site with @hollware/nuxt', () => {
  it('renders the main menu a ChangeSet sets in es, with the path of the page it links, in its preview only', async () => {
    if (helpAgent === undefined) throw new Error('no agent')
    const field = (value: unknown, key: string): unknown =>
      typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
    const opened = await helpAgent.call('create_changeset', { title: 'Main menu' })
    const changeset = field(opened.output['changeset'], 'id')
    const cuenta = await helpAgent.call('get_entry', {
      collection: 'help',
      locale: 'es',
      slug: 'cuenta',
    })
    const set = await helpAgent.call('set_menu', {
      changeset,
      name: 'main',
      revision: 0,
      items: [
        { depth: 0, label: { es: 'Ayuda', en: 'Help' }, link: null },
        { depth: 1, link: { entry: field(cuenta.output['entry'], 'id') } },
        { depth: 0, label: { es: 'Blog', en: 'Blog' }, link: { path: '/en/' } },
      ],
    })
    const made = await helpAgent.call('preview_changeset', {
      id: changeset,
      path: '/ayuda/cuenta/',
    })
    const link = new URL(String(made.output['url']))
    const DEMO = 'https://demo.hollware.com'
    const demo = server.getWorker(NUXT_WORKER)
    const redeemed = await demo.fetch(`${DEMO}${link.pathname}${link.search}`, {
      method: 'POST',
      headers: { origin: DEMO },
      redirect: 'manual',
    })
    const cookie = (redeemed.headers.get('set-cookie') ?? '').split(';')[0] ?? ''

    const previewed = await (
      await demo.fetch(`${DEMO}/ayuda/cuenta/`, { headers: { cookie } })
    ).text()
    const published = await (await nuxtFetch(server, '/ayuda/cuenta/')).text()

    expect([set.output['outcome'], set.output['revision']]).toEqual(['recorded', 1])
    const menu = previewed.match(/<nav aria-label="Menú">.*?<\/nav>/s)?.[0] ?? ''
    expect(
      [...menu.matchAll(/<(span|a)(?: href="([^"]*)")?>([^<]*)<\/\1>/g)].map(
        ([, tag, href, text]) => [tag, href ?? null, text],
      ),
    ).toEqual([
      ['span', null, 'Ayuda'],
      ['a', '/ayuda/cuenta/', 'Cuenta'],
      ['a', '/en/', 'Blog'],
    ])
    expect(menu.match(/<ul>/g)).toHaveLength(2)
    expect(published).not.toContain('aria-label="Menú"')
  })
})

describe('the sections of a post', () => {
  sectionsSuite({
    fetch: (path) => nuxtFetch(server, path),
    page: '/en/blog/from-draft-to-published/',
    agent: () => helpAgent,
  })
})

describe('the preview of a ChangeSet on a Nuxt site', () => {
  changesetPreviewSuite({
    server,
    worker: NUXT_WORKER,
    page: '/en/blog/from-draft-to-published/',
    agent: () => helpAgent,
  })
})
