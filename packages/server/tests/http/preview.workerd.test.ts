import { defineCollection, defineConfig } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import * as z from 'zod'

import { allHandlers } from '../../src/ops/index.ts'
import { seedSite } from '../support/sites.ts'
import { adminPerson, call } from './admin-session.ts'
import { boot, CONFIG, OTHER_SITE_KEY, SITE_KEY } from './support.ts'

const handlers = allHandlers()

const SECRET = 'q'.repeat(32)
const DRAFT = 'from-draft-to-published'
const PUBLISHED = 'edge-caching-basics'

const WITH_URL = defineConfig({
  sites: {
    [SITE_KEY]: {
      locales: ['en', 'es'],
      defaultLocale: 'en',
      url: 'https://site.example/',
      collections: {
        blog: defineCollection({
          schema: z.object({ title: z.string().min(1) }),
          routes: { en: '/blog/:slug/', es: '/es/blog/:slug/' },
        }),
      },
    },
  },
})

let seededOnce: ReturnType<typeof seedSite> | undefined
let otherOnce: ReturnType<typeof seedSite> | undefined

async function world(options: { url?: boolean; secret?: boolean; now?: string } = {}) {
  const seeded = await (seededOnce ??= seedSite(env.DB, SITE_KEY))
  const other = await (otherOnce ??= seedSite(env.DB, OTHER_SITE_KEY))
  const worker = boot({
    handlers,
    config: options.url === false ? CONFIG : WITH_URL,
    ...(options.now === undefined ? {} : { now: options.now }),
    bindings: options.secret === false ? {} : { HOLLWARE_SECRET: SECRET },
  })
  const idOf = (slug: string, from = seeded) => {
    const found = from.entries.find((entry) => entry.slug === slug)
    if (found === undefined) throw new Error(`no seeded entry ${slug}`)
    return found.id
  }
  return { worker, seeded, other, idOf }
}

interface Made {
  expiresAt: string | null
  url: string | null
  embedUrl: string | null
}

const TICKET = /^hw_pvt_[0-9a-z]{52}$/

function ticketOf(url: string | null): string {
  return new URL(url ?? 'https://none.example').searchParams.get('hollware-preview') ?? ''
}

async function grantsOf(entryId: string) {
  const { results } = await env.DB.prepare(
    `SELECT changeset_id, entry_id, origin, expires_at, redeemed_at FROM preview_grants WHERE entry_id = ?1`,
  )
    .bind(entryId)
    .all()
  return results
}

async function readInPreview(
  worker: Awaited<ReturnType<typeof world>>['worker'],
  read: { token: string; access: string; entryId: string; path: string },
) {
  const made = await (
    await call(worker, read.access, '/v1/admin/preview', { entryId: read.entryId })
  ).json<Made>()
  const opened = await worker.send('/v1/preview/redeem', {
    method: 'POST',
    token: read.token,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ticket: ticketOf(made.url), origin: 'https://site.example' }),
  })
  const { session } = await opened.json<{ session: string }>()
  return worker.send(read.path, {
    token: read.token,
    headers: {
      'hollware-preview-session': session,
      'hollware-preview-origin': 'https://site.example',
    },
  })
}

describe('POST /v1/admin/preview', () => {
  it('makes two links of a quarter of an hour to the draft of the entry on the site, for any member: one to open, one for the frame', async () => {
    const { worker, idOf } = await world()
    const author = await adminPerson(worker, 'author')

    const answer = await call(worker, author.access, '/v1/admin/preview', {
      entryId: idOf(PUBLISHED),
    })
    const made = await answer.json<Made>()
    const opened = ticketOf(made.url)
    const framed = ticketOf(made.embedUrl)

    expect(answer.status).toBe(200)
    expect(answer.headers.get('cache-control')).toBe('no-store')
    expect(made.expiresAt).toBe('2026-10-13T12:15:00.000Z')
    expect([opened, framed]).toEqual([expect.stringMatching(TICKET), expect.stringMatching(TICKET)])
    expect(opened).not.toBe(framed)
    expect(made.url).toBe(`https://site.example/blog/${PUBLISHED}/?hollware-preview=${opened}`)
    expect(made.embedUrl).toBe(
      `https://site.example/blog/${PUBLISHED}/?hollware-preview=${framed}&hollware-embed=1`,
    )
    expect(await grantsOf(idOf(PUBLISHED))).toEqual([
      {
        changeset_id: null,
        entry_id: idOf(PUBLISHED),
        origin: 'https://site.example',
        expires_at: '2026-10-13T12:15:00.000Z',
        redeemed_at: null,
      },
      {
        changeset_id: null,
        entry_id: idOf(PUBLISHED),
        origin: 'https://site.example',
        expires_at: '2026-10-13T12:15:00.000Z',
        redeemed_at: null,
      },
    ])
  })

  it('answers no link, and makes none, when the site has no url', async () => {
    const { worker, idOf } = await world({ url: false })
    const owner = await adminPerson(worker, 'owner')

    const made = await (
      await call(worker, owner.access, '/v1/admin/preview', { entryId: idOf(DRAFT) })
    ).json<Made>()

    expect(made).toEqual({ expiresAt: null, url: null, embedUrl: null })
    expect(await grantsOf(idOf(DRAFT))).toEqual([])
  })

  it('writes a line of the activity log, and never the token', async () => {
    const { worker, idOf } = await world({ now: '2026-10-13T12:30:00.000Z' })
    const person = await adminPerson(worker, 'author')

    const made = await (
      await call(worker, person.access, '/v1/admin/preview', { entryId: idOf(PUBLISHED) })
    ).json<Made>()

    const { results } = await env.DB.prepare(
      `SELECT action, outcome, actor_kind, actor_user_id, target_type, target_id, detail
       FROM audit_log WHERE site_id = ?1 AND actor_user_id = ?2`,
    )
      .bind(SITE_KEY, person.userId)
      .all()
    expect(results).toEqual([
      {
        action: 'preview.create',
        outcome: 'ok',
        actor_kind: 'user',
        actor_user_id: person.userId,
        target_type: 'entry',
        target_id: idOf(PUBLISHED),
        detail: '{"expiresAt":"2026-10-13T12:45:00.000Z"}',
      },
    ])
    expect(JSON.stringify(results)).not.toContain(ticketOf(made.url))
    expect(JSON.stringify(results)).not.toContain(ticketOf(made.embedUrl))
  })

  it('refuses an entry that is not of the site, and a body that names none', async () => {
    const { worker, idOf, other } = await world()
    const owner = await adminPerson(worker, 'owner')
    const send = async (body: unknown) => {
      const answer = await call(worker, owner.access, '/v1/admin/preview', body)
      return [answer.status, (await answer.json<{ code: string }>()).code]
    }

    expect(await send({ entryId: idOf(DRAFT, other) })).toEqual([404, 'not_found'])
    expect(await send({ entryId: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW' })).toEqual([404, 'not_found'])
    expect(await send({ entryId: 'nope' })).toEqual([400, 'invalid_input'])
    expect(await send({})).toEqual([400, 'invalid_input'])
  })

  it('is the admin only: a personal token, even an owner`s, is refused', async () => {
    const { worker, idOf } = await world()
    const owner = await adminPerson(worker, 'owner')

    const answer = await call(worker, owner.token, '/v1/admin/preview', { entryId: idOf(DRAFT) })

    expect(answer.status).toBe(403)
    expect((await answer.json<{ message: string }>()).message).toBe('Only the admin may do this.')
  })

  it('answers 503 unavailable, naming the secret, when the Worker has none', async () => {
    const { worker, idOf } = await world({ secret: false })
    const owner = await adminPerson(worker, 'owner')

    const answer = await call(worker, owner.access, '/v1/admin/preview', { entryId: idOf(DRAFT) })

    expect(answer.status).toBe(503)
    expect(await answer.json()).toEqual({
      code: 'unavailable',
      message: 'This Hollware cannot make preview links: it has no signing secret.',
      fix: 'Set the Worker secret HOLLWARE_SECRET to at least 32 characters (`hollware deploy` makes one), then try again.',
    })
  })
})

describe('POST /v1/admin/preview/document', () => {
  interface Rendered {
    outcome: string
    entry: { id: string; frontmatter: { title?: string }; document: { nodes: unknown[] } }
  }

  it('answers the page an unsaved Markdown makes, as the site reads it, and saves nothing', async () => {
    const { worker, seeded, idOf } = await world()
    const author = await adminPerson(worker, 'author')

    const answer = await call(worker, author.access, '/v1/admin/preview/document', {
      entryId: idOf(DRAFT),
      markdown: '---\ntitle: Written live\n---\n\n# Hello\n\nNot saved yet.\n',
    })
    const rendered = await answer.json<Rendered>()
    const stored = await (
      await readInPreview(worker, {
        token: seeded.token,
        access: author.access,
        entryId: idOf(DRAFT),
        path: `/v1/blog/en/${DRAFT}`,
      })
    ).json<Rendered>()

    expect(answer.status).toBe(200)
    expect(answer.headers.get('cache-control')).toBe('no-store')
    expect(rendered.entry.id).toBe(idOf(DRAFT))
    expect(rendered.entry.frontmatter.title).toBe('Written live')
    expect(rendered.entry.document.nodes).toEqual([
      ['h1', { id: 'hello' }, 'Hello'],
      ['p', {}, 'Not saved yet.'],
    ])
    expect([stored.entry.id, stored.entry.frontmatter]).toEqual([idOf(DRAFT), { tags: ['cms'] }])
  })

  it('refuses Markdown that makes no page, an entry of another site and a body without both', async () => {
    const { worker, idOf, other } = await world()
    const editor = await adminPerson(worker, 'editor')
    const send = async (body: unknown) => {
      const answer = await call(worker, editor.access, '/v1/admin/preview/document', body)
      return [answer.status, (await answer.json<{ code: string }>()).code]
    }

    expect(await send({ entryId: idOf(DRAFT), markdown: '---\ntitle: [\n---\n' })).toEqual([
      400,
      'invalid_input',
    ])
    expect(await send({ entryId: idOf(DRAFT, other), markdown: '# A' })).toEqual([404, 'not_found'])
    expect(await send({ entryId: idOf(DRAFT) })).toEqual([400, 'invalid_input'])
  })

  it('is the admin only: a personal token is refused', async () => {
    const { worker, idOf } = await world()
    const owner = await adminPerson(worker, 'owner')

    const answer = await call(worker, owner.token, '/v1/admin/preview/document', {
      entryId: idOf(DRAFT),
      markdown: '# A',
    })

    expect(answer.status).toBe(403)
  })
})

describe('the read API outside a preview', () => {
  it('answers a published entry with an ETag, revalidated', async () => {
    const { worker, seeded } = await world()

    const first = await worker.send(`/v1/blog/en/${PUBLISHED}`, { token: seeded.token })
    const tag = first.headers.get('etag') ?? ''
    const again = await worker.send(`/v1/blog/en/${PUBLISHED}`, {
      token: seeded.token,
      headers: { 'if-none-match': tag },
    })
    const other = await worker.send('/v1/blog/es/cache-en-el-borde', {
      token: seeded.token,
      headers: { 'if-none-match': tag },
    })

    expect(first.headers.get('cache-control')).toBe('private, no-cache')
    expect([
      first.status,
      again.status,
      other.status,
      /^W\/"[0-9a-f]{32}"$/.test(tag),
      other.headers.get('etag') === tag,
    ]).toEqual([200, 304, 200, true, false])
  })
})

describe('the preview of a draft over the read API', () => {
  const ORIGIN = 'https://site.example'

  async function opened() {
    const { worker, seeded, idOf } = await world()
    const author = await adminPerson(worker, 'author')
    const made = await (
      await call(worker, author.access, '/v1/admin/preview', { entryId: idOf(DRAFT) })
    ).json<Made>()
    const redeem = (ticket: string, origin = ORIGIN) =>
      worker.send('/v1/preview/redeem', {
        method: 'POST',
        token: seeded.token,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ticket, origin }),
      })
    return { worker, seeded, idOf, made, redeem }
  }

  it('redeems the ticket of a link once, on its origin, for a session that reads the draft over the published site', async () => {
    const { worker, seeded, idOf, made, redeem } = await opened()

    const elsewhere = await redeem(ticketOf(made.url), 'https://other.example')
    const answer = await redeem(ticketOf(made.url))
    const again = await redeem(ticketOf(made.url))
    const session = (await answer.json<{ session: string; entry: string }>()).session
    const read = (headers: Record<string, string>) =>
      worker.send(`/v1/blog/en/${DRAFT}`, { token: seeded.token, headers })
    const previewed = await read({
      'hollware-preview-session': session,
      'hollware-preview-origin': ORIGIN,
    })
    const published = await read({})
    const otherOrigin = await read({
      'hollware-preview-session': session,
      'hollware-preview-origin': 'https://other.example',
    })
    const noOrigin = await read({ 'hollware-preview-session': session })

    expect([elsewhere.status, answer.status, again.status]).toEqual([400, 200, 400])
    expect(answer.headers.get('cache-control')).toBe('private, no-store')
    expect(await again.json()).toMatchObject({ code: 'invalid_preview' })
    expect(session).toMatch(/^hw_pvs_/)
    expect([previewed.status, previewed.headers.get('cache-control')]).toEqual([
      200,
      'private, no-store',
    ])
    expect(previewed.headers.get('etag')).toBeNull()
    expect(await previewed.json<{ entry: { id: string } }>().then(({ entry }) => entry.id)).toBe(
      idOf(DRAFT),
    )
    expect(published.status).toBe(404)
    expect([otherOrigin.status, noOrigin.status]).toEqual([400, 400])
    expect(otherOrigin.headers.get('cache-control')).toBe('private, no-store')
    expect(await noOrigin.json()).toMatchObject({
      code: 'invalid_preview',
      message:
        'A read with hollware-preview-session needs hollware-preview-origin, the origin the preview was opened on.',
    })
  })

  it('refuses a body without a ticket and an origin, and any other write to the read API', async () => {
    const { worker, seeded } = await opened()

    const empty = await worker.send('/v1/preview/redeem', {
      method: 'POST',
      token: seeded.token,
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    const write = await worker.send('/v1/blog', { method: 'POST', token: seeded.token })

    expect([empty.status, write.status]).toEqual([400, 405])
    expect(await empty.json()).toMatchObject({ code: 'invalid_input' })
  })
})

describe('the menu of a ChangeSet over the read API', () => {
  it('answers at /v1/site/menus/:name in the preview, and 404 on the published site', async () => {
    const { worker, seeded } = await world()
    const owner = await adminPerson(worker, 'owner')
    const ops = async <Answer>(name: string, body: unknown) =>
      (await call(worker, owner.token, `/v1/ops/${name}`, body)).json<Answer>()
    const { changeset } = await ops<{ changeset: { id: string } }>('create_changeset', {
      title: 'Menus',
    })
    await ops('set_menu', {
      changeset: changeset.id,
      name: 'main',
      revision: 0,
      label: { en: 'Main', es: 'Principal' },
      items: [{ depth: 0, label: { en: 'Blog', es: 'Blog' }, link: { path: '/blog/' } }],
    })
    const made = await ops<{ url: string }>('preview_changeset', { id: changeset.id })
    const opened = await worker.send('/v1/preview/redeem', {
      method: 'POST',
      token: seeded.token,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: ticketOf(made.url), origin: 'https://site.example' }),
    })
    const { session } = await opened.json<{ session: string }>()
    const read = (headers: Record<string, string>) =>
      worker.send('/v1/site/menus/main?locale=es', { token: seeded.token, headers })

    const previewed = await read({
      'hollware-preview-session': session,
      'hollware-preview-origin': 'https://site.example',
    })
    const published = await read({})

    const body = await previewed.json<{ items: { id: string }[] }>()
    expect([previewed.status, previewed.headers.get('cache-control')]).toEqual([
      200,
      'private, no-store',
    ])
    expect(body).toEqual({
      outcome: 'ok',
      name: 'main',
      locale: 'es',
      revision: 1,
      label: 'Principal',
      items: [
        {
          id: body.items[0]?.id,
          label: 'Blog',
          href: '/blog/',
          external: false,
          children: [],
        },
      ],
      tags: ['site'],
    })
    expect([published.status, await published.json()]).toEqual([404, { outcome: 'not_found' }])
  })
})
