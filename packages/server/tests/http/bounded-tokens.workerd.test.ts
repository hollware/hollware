import { catalogRule, contracts, defineCollection, defineConfig, hollware } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

import { HollwareError } from '@hollware/core'

import { BOUNDED_OPERATIONS } from '../../src/boundary.ts'
import { admit } from '../../src/bounded.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { seedToken } from '../auth/support.ts'
import { CLOCK, rpc, SITE, tokenPrincipal } from '../mcp/support.ts'
import { siteSql, storeOf } from '../support/store.ts'
import { boot, OTHER_SITE_KEY, SITE_KEY, type Booted } from './support.ts'

vi.setConfig({ testTimeout: 120_000 })

const handlers = allHandlers()

const reference = catalogRule('reference')
if (reference === undefined) throw new Error('no reference rule')

const CONFIG = defineConfig({
  sites: {
    [SITE_KEY]: {
      locales: ['en', 'es'],
      defaultLocale: 'en',
      collections: {
        guides: defineCollection({
          schema: z.object({
            title: z.string().min(1),
            key: z.string().optional(),
            see: z.string().optional(),
            owner: z
              .string()
              .optional()
              .meta(hollware({ reference: { collection: 'blog', by: 'id' } })),
          }),
          routes: { en: '/guides/:slug/', es: '/es/guias/:slug/' },
          translations: { groupBy: 'key' },
          nesting: { maxDepth: 3 },
          contracts: [
            contracts.internalLinksResolve(),
            reference.make({ field: 'see', collection: 'guides' }, 'error'),
          ],
        }),
        home: defineCollection({
          schema: z.object({ title: z.string().min(1) }),
          singleton: true,
          routes: { en: '/', es: '/es/' },
        }),
        blog: defineCollection({
          schema: z.object({ title: z.string().min(1) }),
          routes: { en: '/blog/:slug/', es: '/es/blog/:slug/' },
        }),
      },
    },
    [OTHER_SITE_KEY]: {
      locales: ['en'],
      defaultLocale: 'en',
      collections: {
        blog: defineCollection({
          schema: z.object({ title: z.string().min(1) }),
          routes: { en: '/blog/:slug/' },
        }),
      },
    },
  },
})

const OUTSIDE = {
  code: 'insufficient_scope',
  message:
    'This token reaches only entries of guides under handbook, by the operations made for it.',
  fix: 'Name what lies within the bounds of the token, or ask an owner for a token that reaches it.',
}

interface Answer {
  readonly status: number
  readonly body: Record<string, unknown>
}

const field = (value: unknown, ...path: (string | number)[]): unknown =>
  path.reduce<unknown>((at, key) => Reflect.get(Object(at), key), value)

const each = (value: unknown, ...path: string[]): unknown[] =>
  Array.isArray(value) ? value.map((one) => field(one, ...path)) : []

const markdown = (title: string) => `---\ntitle: ${title}\n---\n\nBody of ${title}.\n`

const grouped = (title: string, key: string) =>
  `---\ntitle: ${title}\nkey: ${key}\n---\n\nBody of ${title}.\n`

async function op(worker: Booted, token: string, name: string, input: unknown): Promise<Answer> {
  const response = await worker.send(`/v1/ops/${name}`, {
    method: 'POST',
    token,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
  return { status: response.status, body: await response.json<Record<string, unknown>>() }
}

const SECRET = 'a secret of the worker, long enough to seal with'

async function world(
  bounds = '{"collections":["guides"],"paths":["handbook"]}',
  bindings: Record<string, string> = { HOLLWARE_SECRET: SECRET },
) {
  const worker = boot({ handlers, config: CONFIG, bindings })
  const owner = await seedToken(env.DB, SITE_KEY)
  const tag = crypto.randomUUID().slice(0, 8)
  const write = (input: Record<string, unknown>, token = owner.token) =>
    op(worker, token, 'create_draft', {
      idempotencyKey: `create-${crypto.randomUUID()}`,
      locale: 'en',
      ...input,
    })
  const make = async (collection: string, slug: string, title: string, parent?: string) => {
    const made = await write({
      collection,
      slug,
      markdown: markdown(title),
      ...(parent === undefined ? {} : { parent }),
    })
    return String(field(made.body, 'entry', 'id'))
  }
  const handbook = await make('guides', `handbook-${tag}`, `Handbook ${tag}`)
  const setup = await make('guides', `setup-${tag}`, `Setup plan ${tag}`, `handbook-${tag}`)
  const other = await make('guides', `other-${tag}`, `Other ${tag}`)
  const secret = await make('guides', `secret-${tag}`, `Secret plan ${tag}`, `other-${tag}`)
  const hello = await make('blog', `hello-${tag}`, `Hello plan ${tag}`)
  const versions: Record<string, number> = {}
  for (const id of [handbook, setup, other, secret, hello]) {
    const published = await op(worker, owner.token, 'publish', {
      idempotencyKey: `publish-${id}`,
      id,
      version: 1,
    })
    versions[id] = Number(field(published.body, 'entry', 'version'))
  }
  const scoped = bounds.replace('handbook', `handbook-${tag}`).replaceAll('-TAG', `-${tag}`)
  const bounded = await seedToken(env.DB, SITE_KEY, { userId: owner.userId, bounds: scoped })
  const outside = {
    ...OUTSIDE,
    message: OUTSIDE.message.replace('handbook', `handbook-${tag}`),
  }
  return {
    worker,
    owner: owner.token,
    token: bounded.token,
    tag,
    ids: { handbook, setup, other, secret, hello },
    version: (id: string) => versions[id] ?? 0,
    write,
    outside,
    call: (name: string, input: unknown, token = bounded.token) => op(worker, token, name, input),
  }
}

describe('a token bounded to collections and paths', () => {
  it('calls only the operations made for it, over /v1/ops and MCP alike', async () => {
    const { worker, token, call, outside } = await world()

    const refused = await Promise.all(
      [
        'publish',
        'list_revisions',
        'set_menu',
        'delete_entry',
        'list_changesets',
        'upload_asset',
      ].map((name) => call(name, {})),
    )
    const tools = await rpc(worker.endpoint(token), 'modern', 'tools/list')
    const listed = each(field(tools.result, 'tools'), 'name')

    expect(refused).toEqual(Array.from({ length: 6 }, () => ({ status: 403, body: outside })))
    expect(listed.map(String).toSorted()).toEqual([...BOUNDED_OPERATIONS].toSorted())
  })

  it('reads no route of the read API, which answers from the whole site', async () => {
    const { worker, token } = await world()

    const answers = await Promise.all(
      ['/v1/site', '/v1/guides', '/v1/search?q=plan'].map(async (path) => {
        const response = await worker.send(path, { token })
        return [response.status, field(await response.json(), 'code')]
      }),
    )

    expect(answers).toEqual([
      [403, 'insufficient_scope'],
      [403, 'insufficient_scope'],
      [403, 'insufficient_scope'],
    ])
  })

  it('describes, lists, reads and finds only the entries within its bounds', async () => {
    const { call, owner, tag, outside } = await world()

    const described = await call('describe_site', {})
    const full = await call('describe_site', {}, owner)
    const pages: string[] = []
    const cursors: string[] = []
    let cursor: unknown
    do {
      const page = await call('list_entries', {
        collection: 'guides',
        limit: 1,
        ...(cursor === undefined ? {} : { cursor }),
      })
      pages.push(...each(field(page.body, 'entries'), 'slugPath').map(String))
      cursor = field(page.body, 'nextCursor')
      if (typeof cursor === 'string') cursors.push(cursor.slice(0, 3))
    } while (typeof cursor === 'string')
    const raw = field(
      (await call('list_entries', { collection: 'guides', limit: 1 }, owner)).body,
      'nextCursor',
    )
    const unsealed = await call('list_entries', { collection: 'guides', limit: 1, cursor: raw })
    const blog = await call('list_entries', { collection: 'blog' })
    const found = await call('search', { query: 'plan' })
    const secret = await call('get_entry', {
      collection: 'guides',
      locale: 'en',
      slug: `secret-${tag}`,
    })
    const setup = await call('get_entry', {
      collection: 'guides',
      locale: 'en',
      slug: `setup-${tag}`,
    })
    const related = await call('get_entry', {
      collection: 'guides',
      locale: 'en',
      slug: `setup-${tag}`,
      related: true,
    })
    const routed = await call(
      'get_entry',
      { collection: 'guides', locale: 'en', slug: `setup-${tag}` },
      owner,
    )
    const passages = await call('search', { query: 'plan', passages: true })
    const listed = await call('list_entries', { collection: 'guides' })

    expect(each(field(described.body, 'site', 'collections'), 'name')).toEqual(['guides'])
    expect(
      [full, described].map((one) =>
        field(one.body, 'site', 'collections', 0, 'schema', 'properties', 'owner'),
      ),
    ).toEqual([
      { 'x-hollware': { reference: { collection: 'blog', by: 'id' } }, type: 'string' },
      { type: 'string' },
    ])
    expect(Object.keys(Object(field(full.body, 'site')))).toEqual([
      'key',
      'locales',
      'defaultLocale',
      'localeFallbacks',
      'url',
      'styleGuide',
      'contracts',
      'collections',
      'menus',
    ])
    expect(Object.keys(Object(field(described.body, 'site')))).toEqual([
      'key',
      'locales',
      'defaultLocale',
      'url',
      'styleGuide',
      'contracts',
      'collections',
    ])
    expect([
      field(full.body, 'site', 'url'),
      field(described.body, 'site', 'url'),
      field(full.body, 'site', 'collections', 0, 'routes'),
      field(described.body, 'site', 'collections', 0, 'routes'),
    ]).toEqual([null, null, { en: '/guides/:slug/', es: '/es/guias/:slug/' }, {}])
    expect(pages.toSorted()).toEqual([`handbook-${tag}`, `handbook-${tag}/setup-${tag}`])
    expect([...new Set(cursors)]).toEqual(['v2.'])
    expect([typeof raw, unsealed.status, field(unsealed.body, 'code')]).toEqual([
      'string',
      400,
      'invalid_input',
    ])
    expect(blog).toEqual({ status: 403, body: outside })
    expect(each(field(found.body, 'results'), 'entry', 'slugPath')).toEqual([
      `handbook-${tag}/setup-${tag}`,
    ])
    expect(secret).toEqual({ status: 200, body: { outcome: 'not_found' } })
    expect([field(setup.body, 'entry', 'slugPath'), 'ancestors' in setup.body]).toEqual([
      `handbook-${tag}/setup-${tag}`,
      false,
    ])
    expect(related).toEqual({ status: 403, body: outside })
    expect([
      field(routed.body, 'entry', 'path'),
      field(setup.body, 'entry', 'path'),
      each(field(found.body, 'results'), 'entry', 'path'),
      each(field(passages.body, 'results'), 'passage', 'url'),
      each(field(listed.body, 'entries'), 'path'),
    ]).toEqual([`/guides/handbook-${tag}/setup-${tag}/`, null, [null], [null], [null, null]])
  })

  it('creates, edits and moves entries within its bounds and nowhere else', async () => {
    const { call, write, owner, token, tag, ids, version, outside } = await world()
    const source = field(
      (await call('get_entry', { collection: 'guides', locale: 'en', slug: `other-${tag}` }, owner))
        .body,
      'entry',
      'revision',
    )

    const inside = await write(
      {
        collection: 'guides',
        slug: `intro-${tag}`,
        parent: `handbook-${tag}`,
        markdown: markdown('Intro'),
      },
      token,
    )
    const refused = await Promise.all([
      call('update_draft', {
        idempotencyKey: `edit-${tag}-source`,
        id: ids.setup,
        version: version(ids.setup),
        markdown: markdown('Setup plan, translated'),
        translatedFrom: { locale: 'en', revision: source },
      }),
      call('validate', {
        collection: 'guides',
        locale: 'en',
        slug: `other-${tag}`,
        markdown: markdown('Other'),
        id: ids.other,
      }),
      write(
        {
          collection: 'guides',
          slug: `leak-${tag}`,
          parent: `other-${tag}`,
          markdown: markdown('Leak'),
        },
        token,
      ),
      write({ collection: 'guides', slug: `loose-${tag}`, markdown: markdown('Loose') }, token),
      write({ collection: 'blog', slug: `post-${tag}`, markdown: markdown('Post') }, token),
      write(
        {
          collection: 'guides',
          slug: `ghost-${tag}`,
          parent: `missing-${tag}`,
          markdown: markdown('Ghost'),
        },
        token,
      ),
      call('update_draft', {
        idempotencyKey: `edit-${tag}-other`,
        id: ids.other,
        version: version(ids.other),
        markdown: markdown('Mine now'),
      }),
      call('move_entry', {
        idempotencyKey: `move-${tag}-out`,
        id: String(field(inside.body, 'entry', 'id')),
        version: 1,
        parent: `other-${tag}`,
      }),
      call('move_entry', {
        idempotencyKey: `move-${tag}-root`,
        id: String(field(inside.body, 'entry', 'id')),
        version: 1,
        parent: null,
      }),
    ])
    const edited = await call('update_draft', {
      idempotencyKey: `edit-${tag}-setup`,
      id: ids.setup,
      version: version(ids.setup),
      markdown: markdown('Setup plan, again'),
    })
    const renamed = await call('move_entry', {
      idempotencyKey: `move-${tag}-rename`,
      id: String(field(inside.body, 'entry', 'id')),
      version: 1,
      slug: `intro-two-${tag}`,
    })

    expect([
      inside.status,
      field(inside.body, 'outcome'),
      field(inside.body, 'entry', 'slugPath'),
    ]).toEqual([200, 'saved', `handbook-${tag}/intro-${tag}`])
    expect(refused).toEqual(Array.from({ length: 9 }, () => ({ status: 403, body: outside })))
    expect(field(edited.body, 'outcome')).toBe('saved')
    expect([field(renamed.body, 'outcome'), field(renamed.body, 'entry', 'slugPath')]).toEqual([
      'moved',
      `handbook-${tag}/intro-two-${tag}`,
    ])
  })

  it('reads no public path of the redirect a move leaves, in its ChangeSet or on the site', async () => {
    const { call, owner, tag, ids, version } = await world()
    const own = String(
      field(
        (await call('create_changeset', { idempotencyKey: `open-${tag}`, title: 'Moves' })).body,
        'changeset',
        'id',
      ),
    )
    const staged = await call('move_entry', {
      idempotencyKey: `move-${tag}-staged`,
      id: ids.setup,
      version: version(ids.setup),
      changeset: own,
      slug: `setup-staged-${tag}`,
    })
    await call('abandon_changeset', { idempotencyKey: `abandon-${tag}`, id: own }, owner)
    await call('unpublish', { idempotencyKey: `unpublish-${tag}`, id: ids.setup }, owner)
    const current = async (slug: string) =>
      Number(
        field(
          (await call('get_entry', { collection: 'guides', locale: 'en', slug }, owner)).body,
          'entry',
          'version',
        ),
      )
    const moved = await call('move_entry', {
      idempotencyKey: `move-${tag}-direct`,
      id: ids.setup,
      version: await current(`setup-${tag}`),
      slug: `setup-moved-${tag}`,
    })
    const back = await call(
      'move_entry',
      {
        idempotencyKey: `move-${tag}-back`,
        id: ids.setup,
        version: await current(`setup-moved-${tag}`),
        slug: `setup-${tag}`,
      },
      owner,
    )
    const redirect = (answer: Answer) => [
      field(answer.body, 'outcome'),
      field(answer.body, 'redirect', 'fromPath'),
      field(answer.body, 'redirect', 'toPath'),
    ]

    expect(redirect(staged)).toEqual(['moved', null, null])
    expect(redirect(moved)).toEqual(['moved', null, null])
    expect(redirect(back)).toEqual([
      'moved',
      `/guides/handbook-${tag}/setup-moved-${tag}/`,
      `/guides/handbook-${tag}/setup-${tag}/`,
    ])
  })

  it('edits the drafts of its own ChangeSet and asks for its review, but reaches no other ChangeSet', async () => {
    const { call, owner, tag, ids, version, outside } = await world()

    const opened = await call('create_changeset', {
      idempotencyKey: `open-${tag}`,
      title: 'Handbook pass',
    })
    const own = String(field(opened.body, 'changeset', 'id'))
    const edited = await call('update_draft', {
      idempotencyKey: `edit-${tag}-in-own`,
      id: ids.setup,
      version: version(ids.setup),
      changeset: own,
      markdown: markdown('Setup plan, staged'),
    })
    const read = await call('get_changeset', { id: own })
    const persons = String(
      field(
        (
          await call(
            'create_changeset',
            { idempotencyKey: `open-${tag}-person`, title: 'Person' },
            owner,
          )
        ).body,
        'changeset',
        'id',
      ),
    )
    const theirs = await Promise.all([
      call('get_changeset', { id: persons }),
      call('update_draft', {
        idempotencyKey: `edit-${tag}-in-theirs`,
        id: ids.setup,
        version: version(ids.setup),
        changeset: persons,
        markdown: markdown('Setup plan, theirs'),
      }),
      call('request_review', { idempotencyKey: `review-${tag}-theirs`, changeset: persons }),
      call('abandon_changeset', { idempotencyKey: `abandon-${tag}-theirs`, id: persons }),
    ])
    const asked = await call('request_review', { idempotencyKey: `review-${tag}`, changeset: own })

    expect(field(edited.body, 'outcome')).toBe('saved')
    expect(each(field(read.body, 'items'), 'entry', 'slugPath')).toEqual([
      `handbook-${tag}/setup-${tag}`,
    ])
    expect(theirs).toEqual(Array.from({ length: 4 }, () => ({ status: 403, body: outside })))
    expect(field(asked.body, 'outcome')).toBe('pending_review')
  })

  it.each([
    ['a path', '{"collections":["guides"],"paths":["handbook"]}', 'other'],
    ['a collection', '{"collections":["guides"]}', 'hello'],
  ] as const)(
    'reads no ChangeSet of its own once a person put an entry outside %s of it in it',
    async (_, bounds, by) => {
      const { call, owner, tag, ids, version } = await world(bounds)
      const outside = {
        ...OUTSIDE,
        message: bounds.includes('paths')
          ? OUTSIDE.message.replace('handbook', `handbook-${tag}`)
          : 'This token reaches only entries of guides under any path, by the operations made for it.',
      }
      const own = String(
        field(
          (await call('create_changeset', { idempotencyKey: `open-${tag}`, title: 'Mine' })).body,
          'changeset',
          'id',
        ),
      )
      await call(
        'update_draft',
        {
          idempotencyKey: `edit-${tag}-${by}`,
          id: ids[by],
          version: version(ids[by]),
          changeset: own,
          markdown: markdown('Changed by a person'),
        },
        owner,
      )

      expect(await call('get_changeset', { id: own })).toEqual({ status: 403, body: outside })
      expect(
        await call('request_review', { idempotencyKey: `review-${tag}`, changeset: own }),
      ).toEqual({ status: 403, body: outside })
    },
  )

  it('checks the links it writes as if nothing outside its bounds existed', async () => {
    const { call, write, token, tag } = await world()
    const linking = `---\ntitle: Check\n---\n\nSee [the handbook](/guides/handbook-${tag}/) and [the other](/guides/other-${tag}/).\n`

    const checked = await call('validate', {
      collection: 'guides',
      locale: 'en',
      slug: `check-${tag}`,
      markdown: linking,
    })
    const written = await write(
      {
        collection: 'guides',
        slug: `check-${tag}`,
        parent: `handbook-${tag}`,
        markdown: linking,
      },
      token,
    )
    const asked = await call('request_review', {
      idempotencyKey: `review-${tag}-links`,
      id: field(written.body, 'entry', 'id'),
      version: 1,
    })

    expect(each(field(checked.body, 'verdict', 'errors'), 'params', 'href')).toEqual([
      `/guides/other-${tag}/`,
    ])
    expect(each(field(checked.body, 'verdict', 'errors'), 'code')).toEqual([
      'internal-links-resolve.missing',
    ])
    expect(each(field(asked.body, 'verdict', 'errors'), 'params', 'href')).toEqual([
      `/guides/other-${tag}/`,
    ])
  })

  it('asks for no review that takes an entry off the site or groups one outside its bounds', async () => {
    const { call, tag, ids, version, outside } = await world()

    const answers = await Promise.all([
      call('request_review', {
        idempotencyKey: `review-${tag}-off`,
        id: ids.setup,
        version: version(ids.setup),
        unpublish: [{ id: ids.handbook, version: version(ids.handbook) }],
      }),
      call('request_review', {
        idempotencyKey: `review-${tag}-group`,
        id: ids.setup,
        version: version(ids.setup),
        group: [{ id: ids.secret, version: version(ids.secret) }],
      }),
    ])

    expect(answers).toEqual([
      { status: 403, body: outside },
      { status: 403, body: outside },
    ])
  })
})

describe('a token bounded to a ChangeSet', () => {
  it('writes only in that ChangeSet and opens none', async () => {
    const first = await world()
    const persons = String(
      field(
        (
          await first.call(
            'create_changeset',
            { idempotencyKey: `open-${first.tag}`, title: 'Person' },
            first.owner,
          )
        ).body,
        'changeset',
        'id',
      ),
    )
    const bounded = await seedToken(env.DB, SITE_KEY, {
      bounds: JSON.stringify({ paths: [`handbook-${first.tag}`], changeset: persons }),
    })
    const call = (name: string, input: unknown) => first.call(name, input, bounded.token)
    const outside = {
      ...OUTSIDE,
      message: `This token reaches only entries of any collection under handbook-${first.tag} in ${persons}, by the operations made for it.`,
    }

    const answers = await Promise.all([
      call('update_draft', {
        idempotencyKey: `edit-${first.tag}-head`,
        id: first.ids.setup,
        version: first.version(first.ids.setup),
        markdown: markdown('Setup plan, on the head'),
      }),
      call('create_changeset', { idempotencyKey: `open-${first.tag}-own`, title: 'Own' }),
      call('abandon_changeset', { idempotencyKey: `abandon-${first.tag}`, id: persons }),
    ])
    const staged = await call('update_draft', {
      idempotencyKey: `edit-${first.tag}-staged`,
      id: first.ids.setup,
      version: first.version(first.ids.setup),
      changeset: persons,
      markdown: markdown('Setup plan, staged'),
    })

    expect(answers).toEqual(Array.from({ length: 3 }, () => ({ status: 403, body: outside })))
    expect(field(staged.body, 'outcome')).toBe('saved')
  })
})

describe('a token bounded to a ChangeSet that is not open', () => {
  it('answers every call with one refusal naming that ChangeSet and the fix, and works while it is open', async () => {
    const { worker, owner, call, tag, ids, version } = await world()
    const opened = async (key: string, token = owner) =>
      String(
        field(
          (await call('create_changeset', { idempotencyKey: `open-${key}`, title: key }, token))
            .body,
          'changeset',
          'id',
        ),
      )
    const elsewhere = await seedToken(env.DB, OTHER_SITE_KEY)
    const foreign = await opened(`${tag}-foreign`, elsewhere.token)
    const abandoned = await opened(`${tag}-abandoned`)
    await call('abandon_changeset', { idempotencyKey: `abandon-${tag}`, id: abandoned }, owner)
    const activated = await opened(`${tag}-activated`)
    await siteSql(SITE_KEY)
      .prepare(
        "UPDATE changesets SET status = 'activated', activated_at = ?1, release_id = ?2 WHERE id = ?3",
      )
      .bind('2026-10-02T00:00:00.000Z', `rel_${tag}`, activated)
      .run()
    const open = await opened(`${tag}-open`)
    const missing = 'chs_01JZ8X0000000000000000ABCD'
    const tokenFor = async (changeset: string) =>
      (
        await seedToken(env.DB, SITE_KEY, {
          bounds: JSON.stringify({ paths: [`handbook-${tag}`], changeset }),
        })
      ).token
    const calls = async (changeset: string, token: string) => [
      await call('describe_site', {}, token),
      await call('get_changeset', { id: changeset }, token),
      await call(
        'update_draft',
        {
          idempotencyKey: `edit-${tag}-${changeset}`,
          id: ids.setup,
          version: version(ids.setup),
          changeset,
          markdown: markdown('Setup plan, staged'),
        },
        token,
      ),
      await call(
        'publish',
        { idempotencyKey: `publish-${tag}-${changeset}`, id: ids.setup },
        token,
      ),
    ]
    const refusal = (changeset: string) => ({
      status: 403,
      body: {
        code: 'insufficient_scope',
        message: `This token is bounded to the ChangeSet ${changeset}, which this site does not hold open: it is not here, or it was abandoned or activated. The token reaches nothing.`,
        fix: 'Open a ChangeSet, then create a new token bounded to it: hollware token create … --changeset <id>.',
      },
    })

    const refused = await Promise.all(
      [missing, foreign, abandoned, activated].map(async (changeset) =>
        calls(changeset, await tokenFor(changeset)),
      ),
    )
    const viaMcp = await rpc(worker.endpoint(await tokenFor(missing)), 'modern', 'tools/call', {
      name: 'describe_site',
      arguments: {},
    })
    const working = await calls(open, await tokenFor(open))

    expect(refused).toEqual(
      [missing, foreign, abandoned, activated].map((changeset) =>
        Array.from({ length: 4 }, () => refusal(changeset)),
      ),
    )
    expect(field(viaMcp.result, 'content', 0, 'text')).toBe(
      JSON.stringify({
        code: refusal(missing).body.code,
        message: refusal(missing).body.message,
        fix: refusal(missing).body.fix,
      }),
    )
    expect(working.map(({ status }) => status)).toEqual([200, 200, 200, 403])
    expect(field(working[2]?.body, 'outcome')).toBe('saved')
  })
})

describe('a bounded token and translation groups', () => {
  it('joins no translation group that holds an entry outside its bounds, by any write', async () => {
    const { call, write, owner, token, tag, ids, version, outside } = await world()
    await write({
      collection: 'guides',
      locale: 'es',
      slug: `secreto-${tag}`,
      markdown: grouped('Secreto', `drafted-${tag}`),
    })
    const shown = await write({
      collection: 'guides',
      locale: 'es',
      slug: `otro-${tag}`,
      markdown: grouped('Otro', `shown-${tag}`),
    })
    await call(
      'publish',
      { idempotencyKey: `publish-${tag}-otro`, id: field(shown.body, 'entry', 'id'), version: 1 },
      owner,
    )
    await write({
      collection: 'guides',
      locale: 'es',
      slug: `handbook-${tag}`,
      markdown: grouped('Manual', `hand-${tag}`),
    })
    const own = String(
      field(
        (await call('create_changeset', { idempotencyKey: `open-${tag}`, title: 'Mine' })).body,
        'changeset',
        'id',
      ),
    )

    const refused = await Promise.all([
      ...[`drafted-${tag}`, `shown-${tag}`].map((key) =>
        write(
          {
            collection: 'guides',
            slug: `join-${key}`,
            parent: `handbook-${tag}`,
            markdown: grouped('Join', key),
          },
          token,
        ),
      ),
      write(
        {
          collection: 'guides',
          slug: `staged-${tag}`,
          changeset: own,
          markdown: grouped('Staged', `drafted-${tag}`),
        },
        token,
      ),
      call('update_draft', {
        idempotencyKey: `edit-${tag}-group`,
        id: ids.setup,
        version: version(ids.setup),
        markdown: grouped('Setup plan', `drafted-${tag}`),
      }),
      call('update_fields', {
        idempotencyKey: `fields-${tag}-group`,
        id: ids.setup,
        fields: { key: { hash: null, value: `shown-${tag}` } },
      }),
    ])
    const checked = await call('validate', {
      collection: 'guides',
      locale: 'es',
      slug: `check-${tag}`,
      markdown: grouped('Comprobar', `shown-${tag}`),
    })
    const joined = await write(
      {
        collection: 'guides',
        slug: `intro-${tag}`,
        parent: `handbook-${tag}`,
        markdown: grouped('Intro', `hand-${tag}`),
      },
      token,
    )

    expect(refused).toEqual(Array.from({ length: 5 }, () => ({ status: 403, body: outside })))
    expect(each(field(checked.body, 'verdict', 'errors'), 'code')).toEqual([])
    expect([
      field(joined.body, 'outcome'),
      field(joined.body, 'entry', 'translationGroup'),
    ]).toEqual(['saved', `hand-${tag}`])
  })
})

describe('a bounded token and a long run of entries outside its bounds', () => {
  const decoded = (cursor: string): unknown => {
    try {
      return JSON.parse(atob(cursor.replaceAll('-', '+').replaceAll('_', '/')))
    } catch {
      return null
    }
  }

  it('answers what it found within ten pages with a cursor that names no entry outside', async () => {
    const { worker, call, write, token, tag, ids } = await world(undefined, {
      HOLLWARE_SECRET: SECRET,
    })
    worker.clock.set('2026-10-14T00:00:00.000Z')
    for (let at = 0; at < 11; at += 1) {
      await write({ collection: 'guides', slug: `far-${at}-${tag}`, markdown: markdown('Far') })
    }
    worker.clock.set('2026-10-15T00:00:00.000Z')
    const near = await write(
      {
        collection: 'guides',
        slug: `near-${tag}`,
        parent: `handbook-${tag}`,
        markdown: markdown('Near'),
      },
      token,
    )
    const pages: { readonly slugs: string[]; readonly cursor: unknown }[] = []
    let cursor: unknown
    do {
      const page = await call('list_entries', {
        collection: 'guides',
        limit: 1,
        ...(cursor === undefined ? {} : { cursor }),
      })
      cursor = field(page.body, 'nextCursor')
      pages.push({ slugs: each(field(page.body, 'entries'), 'slug').map(String), cursor })
    } while (typeof cursor === 'string')
    const named = pages.map(({ cursor: one }) =>
      typeof one === 'string' ? JSON.stringify(field(decoded(one), 'i') ?? 'sealed') : 'end',
    )
    const forged = await call('list_entries', {
      collection: 'guides',
      limit: 1,
      cursor: `v2.${String(pages[1]?.cursor).slice(3).split('').reverse().join('')}`,
    })
    const theirs = await call(
      'list_entries',
      { collection: 'guides', limit: 1, cursor: pages[1]?.cursor },
      String(
        (
          await seedToken(env.DB, SITE_KEY, {
            bounds: `{"collections":["guides"],"paths":["handbook-${tag}"]}`,
          })
        ).token,
      ),
    )

    const inside = [String(field(near.body, 'entry', 'id')), ids.handbook, ids.setup]

    expect(pages.slice(0, 2).map(({ slugs }) => slugs)).toEqual([[`near-${tag}`], []])
    expect(pages.flatMap(({ slugs }) => slugs).toSorted()).toEqual([
      `handbook-${tag}`,
      `near-${tag}`,
      `setup-${tag}`,
    ])
    expect(named.slice(0, 2)).toEqual(['"sealed"', '"sealed"'])
    expect(
      named.filter(
        (one) =>
          one !== '"sealed"' &&
          one !== 'end' &&
          !inside.map((id) => JSON.stringify(id)).includes(one),
      ),
    ).toEqual([])
    expect([forged.status, field(forged.body, 'code')]).toEqual([400, 'invalid_input'])
    expect([theirs.status, field(theirs.body, 'code')]).toEqual([400, 'invalid_input'])
  })

  it.each([
    ['no secret', {}],
    ['a secret shorter than 32 characters', { HOLLWARE_SECRET: 'thirty-one-characters-long-0000' }],
  ])(
    'tells the owner with %s to set the secret it would seal the cursor with',
    async (_, bindings) => {
      const { worker, token, call, write, tag } = await world(undefined, bindings)
      for (let at = 0; at < 11; at += 1) {
        await write({ collection: 'guides', slug: `far-${at}-${tag}`, markdown: markdown('Far') })
      }
      const unavailable = {
        status: 503,
        body: {
          code: 'unavailable',
          message:
            'This Hollware cannot seal a cursor: it has no HOLLWARE_SECRET of 32 characters or more.',
          fix: 'Set the Worker secret HOLLWARE_SECRET (`hollware deploy` makes one), then ask again.',
        },
      }

      const listed = await call('list_entries', { collection: 'guides', limit: 1 })
      const resumed = await call('list_entries', {
        collection: 'guides',
        limit: 1,
        cursor: `v2.${btoa(JSON.stringify({ i: 'x' })).replaceAll('=', '')}`,
      })
      const raw = await worker.send('/v1/ops/list_entries', {
        method: 'POST',
        token,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ collection: 'guides', limit: 1 }),
      })

      expect([listed, resumed]).toEqual([unavailable, unavailable])
      expect([raw.status, raw.headers.get('retry-after')]).toEqual([503, null])
    },
  )
})

describe('a bounded token and the source of a translation', () => {
  it('translates an entry within its bounds, by its latest revision or one it names, and none outside', async () => {
    const { call, write, owner, token, tag, ids, version, outside } = await world()
    for (const [id, key] of [
      [ids.handbook, `hand-${tag}`],
      [ids.other, `away-${tag}`],
    ] as const) {
      await call(
        'update_draft',
        {
          idempotencyKey: `group-${id}`,
          id,
          version: version(id),
          markdown: grouped(`Grouped ${key}`, key),
        },
        owner,
      )
    }
    const revisionOf = async (slug: string) =>
      field(
        (await call('get_entry', { collection: 'guides', locale: 'en', slug }, owner)).body,
        'entry',
        'revision',
      )
    const [handbook, other] = [
      await revisionOf(`handbook-${tag}`),
      await revisionOf(`other-${tag}`),
    ]
    const translate = (slug: string, key: string, translatedFrom: object) =>
      write(
        {
          collection: 'guides',
          locale: 'es',
          slug,
          markdown: grouped(`Traducción ${slug}`, key),
          translatedFrom,
          ...(slug === `handbook-${tag}` ? {} : { parent: `handbook-${tag}` }),
        },
        token,
      )

    const latest = await translate(`handbook-${tag}`, `hand-${tag}`, { locale: 'en' })
    const latestId = String(field(latest.body, 'entry', 'id'))
    const again = await call('update_draft', {
      idempotencyKey: `again-${tag}`,
      id: latestId,
      version: 1,
      markdown: grouped('Traducción de nuevo', `hand-${tag}`),
      translatedFrom: { locale: 'en' },
    })
    const named = await call('update_draft', {
      idempotencyKey: `named-${tag}`,
      id: latestId,
      version: Number(field(again.body, 'entry', 'version')),
      markdown: grouped('Traducción nombrada', `hand-${tag}`),
      translatedFrom: { locale: 'en', revision: handbook },
    })
    const refused = await Promise.all([
      translate(`fuera-${tag}`, `away-${tag}`, { locale: 'en' }),
      translate(`nombrada-${tag}`, `away-${tag}`, { locale: 'en', revision: other }),
    ])

    expect([latest.status, field(latest.body, 'outcome')]).toEqual([200, 'saved'])
    expect([again.status, field(again.body, 'outcome')]).toEqual([200, 'saved'])
    expect([named.status, field(named.body, 'outcome')]).toEqual([200, 'saved'])
    expect(refused).toEqual([
      { status: 403, body: outside },
      { status: 403, body: outside },
    ])
  })
})

describe('a bounded token and the ancestors outside its bounds', () => {
  it('says nothing of whether an ancestor outside its bounds is published', async () => {
    const { call, write, owner, token, tag, ids } = await world(
      '{"collections":["guides"],"paths":["handbook/setup-TAG","wing-TAG/hall-TAG"]}',
    )
    await write({ collection: 'guides', slug: `wing-${tag}`, markdown: markdown('Wing') })
    await write({ collection: 'blog', slug: `wing-${tag}`, markdown: markdown('Wing post') })
    const hall = await write({
      collection: 'guides',
      slug: `hall-${tag}`,
      parent: `wing-${tag}`,
      markdown: markdown('Hall'),
    })
    const made = await write(
      {
        collection: 'guides',
        slug: `step-${tag}`,
        parent: `setup-${tag}`,
        markdown: markdown('Step'),
      },
      token,
    )
    const linking = `---\ntitle: Hall\n---\n\nSee [the post](/blog/wing-${tag}/) and [the other](/guides/other-${tag}/).\n`
    const errors = async (slug: string, entry: Answer, body: string) =>
      each(
        field(
          (
            await call('validate', {
              collection: 'guides',
              locale: 'en',
              slug,
              markdown: body,
              id: String(field(entry.body, 'entry', 'id')),
            })
          ).body,
          'verdict',
          'errors',
        ),
        'contract',
      )

    const published = await errors(`step-${tag}`, made, markdown('Step'))
    const drafted = await errors(`hall-${tag}`, hall, linking)
    await call('unpublish', { idempotencyKey: `unpublish-${tag}-setup`, id: ids.setup }, owner)
    const unpublished = await errors(`step-${tag}`, made, markdown('Step'))

    expect([made.status, field(made.body, 'entry', 'slugPath')]).toEqual([
      200,
      `handbook-${tag}/setup-${tag}/step-${tag}`,
    ])
    expect(published).toEqual([])
    expect(drafted).toEqual(['internal-links-resolve', 'internal-links-resolve'])
    expect(unpublished).toEqual(['entry-parent'])
  })
})

describe('a bounded token and what its errors name', () => {
  it('learns nothing of the entry a singleton holds outside its bounds', async () => {
    const { call, write, token, tag } = await world(
      '{"collections":["guides","home"],"paths":["handbook"]}',
    )
    await write({ collection: 'home', slug: `home-${tag}`, markdown: markdown('Home') })

    const second = await write(
      { collection: 'home', slug: `handbook-${tag}`, markdown: markdown('Second home') },
      token,
    )
    const described = await call('describe_site', {})

    expect(second).toEqual({
      status: 403,
      body: {
        ...OUTSIDE,
        message: `This token reaches only entries of guides,home under handbook-${tag}, by the operations made for it.`,
      },
    })
    expect(each(field(described.body, 'site', 'collections'), 'name')).toEqual(['guides', 'home'])
  })

  it('tells a slug held outside its bounds from one held inside only as any other refusal', async () => {
    const { call, write, token, tag, ids, outside } = await world()
    const inside = await write(
      {
        collection: 'guides',
        slug: `intro-${tag}`,
        parent: `handbook-${tag}`,
        markdown: markdown('Intro'),
      },
      token,
    )
    const intro = String(field(inside.body, 'entry', 'id'))

    const held = await Promise.all([
      call('validate', {
        collection: 'guides',
        locale: 'en',
        slug: `secret-${tag}`,
        markdown: markdown('Secret'),
      }),
      write(
        {
          collection: 'guides',
          slug: `secret-${tag}`,
          parent: `handbook-${tag}`,
          markdown: markdown('Secret'),
        },
        token,
      ),
      call('move_entry', {
        idempotencyKey: `move-${tag}-taken`,
        id: intro,
        version: 1,
        slug: `secret-${tag}`,
      }),
    ])
    const own = await Promise.all([
      call('validate', {
        collection: 'guides',
        locale: 'en',
        slug: `setup-${tag}`,
        markdown: markdown('Setup'),
      }),
      call('move_entry', {
        idempotencyKey: `move-${tag}-own`,
        id: intro,
        version: 1,
        slug: `setup-${tag}`,
      }),
    ])

    expect(held).toEqual(Array.from({ length: 3 }, () => ({ status: 403, body: outside })))
    expect(each(field(own[0].body, 'verdict', 'errors'), 'params', 'holder')).toEqual([ids.setup])
    expect([own[1].status, field(own[1].body, 'outcome')]).toEqual([200, 'taken'])
  })

  it('reads no finding a person was given about entries outside its bounds', async () => {
    const { call, owner, tag, ids, version } = await world()
    await call(
      'update_draft',
      {
        idempotencyKey: `edit-${tag}-see`,
        id: ids.setup,
        version: version(ids.setup),
        markdown: `---\ntitle: Setup plan\nsee: ghost-${tag}\n---\n\nBody.\n`,
      },
      owner,
    )
    const asked = { collection: 'guides', locale: 'en', slug: `setup-${tag}` }

    const theirs = await call('get_entry', asked, owner)
    const read = await call('get_entry', asked)

    expect(each(field(theirs.body, 'entry', 'verdict', 'errors'), 'code')).toEqual([
      'reference.missing',
    ])
    expect([
      field(read.body, 'entry', 'verdict', 'ok'),
      field(read.body, 'entry', 'verdict', 'errors'),
    ]).toEqual([true, []])
  })
})

describe('a bounded token and the conflicts of its own ChangeSet', () => {
  it.each([
    ['collection', '{"collections":["guides"],"paths":["handbook"]}', 'handbook'],
    ['path', '{"collections":["guides","blog"],"paths":["handbook"]}', 'hello-away'],
  ] as const)(
    'reads no conflict about an entry its draft links to, moved outside the %s of its bounds',
    async (_, bounds, to) => {
      const { call, owner, tag, ids, version } = await world(bounds)
      const outside = {
        ...OUTSIDE,
        message: `This token reaches only entries of ${bounds.includes('blog') ? 'guides,blog' : 'guides'} under handbook-${tag}, by the operations made for it.`,
      }
      const titled = (title: string, body: string) => `---\ntitle: ${title}\n---\n\n${body}\n`
      const own = String(
        field(
          (await call('create_changeset', { idempotencyKey: `open-${tag}`, title: 'Mine' })).body,
          'changeset',
          'id',
        ),
      )
      await call('update_draft', {
        idempotencyKey: `edit-${tag}-staged`,
        id: ids.setup,
        version: version(ids.setup),
        changeset: own,
        markdown: titled(`Setup plan ${tag}`, `See [hello](/blog/hello-${tag}/).`),
      })
      const live = await call(
        'update_draft',
        {
          idempotencyKey: `edit-${tag}-live`,
          id: ids.setup,
          version: version(ids.setup),
          markdown: grouped(`Setup plan ${tag}`, `live-${tag}`),
        },
        owner,
      )
      await call(
        'publish',
        {
          idempotencyKey: `publish-${tag}-live`,
          id: ids.setup,
          version: field(live.body, 'entry', 'version'),
        },
        owner,
      )
      const calm = await call('get_changeset', { id: own, conflicts: true })
      const away = await call(
        'move_entry',
        {
          idempotencyKey: `move-${tag}-hello`,
          id: ids.hello,
          version: version(ids.hello),
          slug: `${to}-${tag}`,
        },
        owner,
      )

      const read = await call('get_changeset', { id: own, conflicts: true })

      expect([calm.status, field(away.body, 'outcome')]).toEqual([200, 'moved'])
      expect(read).toEqual({ status: 403, body: outside })
    },
  )

  it('reads no conflict about an entry outside its bounds that its draft names by id', async () => {
    const { call, owner, tag, ids, version } = await world(
      '{"collections":["guides","blog"],"paths":["handbook"]}',
    )
    const own = String(
      field(
        (await call('create_changeset', { idempotencyKey: `open-${tag}`, title: 'Mine' })).body,
        'changeset',
        'id',
      ),
    )
    const staged = await call('update_draft', {
      idempotencyKey: `edit-${tag}-staged`,
      id: ids.setup,
      version: version(ids.setup),
      changeset: own,
      markdown: `---\ntitle: Setup plan ${tag}\nowner: ${ids.hello}\n---\n\nBody of Setup plan ${tag}.\n`,
    })
    const live = await call(
      'update_draft',
      {
        idempotencyKey: `edit-${tag}-live`,
        id: ids.setup,
        version: version(ids.setup),
        markdown: grouped(`Setup plan ${tag}`, `live-${tag}`),
      },
      owner,
    )
    await call(
      'publish',
      {
        idempotencyKey: `publish-${tag}-live`,
        id: ids.setup,
        version: field(live.body, 'entry', 'version'),
      },
      owner,
    )
    const calm = await call('get_changeset', { id: own, conflicts: true })
    const off = await call(
      'unpublish',
      { idempotencyKey: `unpublish-${tag}-hello`, id: ids.hello },
      owner,
    )

    const read = await call('get_changeset', { id: own, conflicts: true })

    expect([field(staged.body, 'outcome'), calm.status, field(off.body, 'outcome')]).toEqual([
      'saved',
      200,
      'unpublished',
    ])
    expect(read).toEqual({
      status: 403,
      body: {
        ...OUTSIDE,
        message: `This token reaches only entries of guides,blog under handbook-${tag}, by the operations made for it.`,
      },
    })
  })
})

describe('a bounded token and the ids of entries no view of its own holds', () => {
  it('refuses an error naming an entry only another ChangeSet or the trash holds, or a revision of an entry outside', async () => {
    const { call, owner, tag, ids, version, write } = await world()
    const other = String(
      field(
        (await call('create_changeset', { idempotencyKey: `open-${tag}`, title: 'Theirs' }, owner))
          .body,
        'changeset',
        'id',
      ),
    )
    const born = await write({
      collection: 'guides',
      slug: `away-${tag}`,
      markdown: markdown('Away'),
      changeset: other,
    })
    const staged = await call(
      'update_draft',
      {
        idempotencyKey: `edit-${tag}-secret`,
        id: ids.secret,
        version: version(ids.secret),
        changeset: other,
        markdown: markdown(`Secret plan ${tag} again`),
      },
      owner,
    )
    const gone = await write({
      collection: 'guides',
      slug: `gone-${tag}`,
      markdown: markdown('Gone'),
    })
    const trashed = await call(
      'delete_entry',
      { idempotencyKey: `delete-${tag}`, id: field(gone.body, 'entry', 'id'), version: 1 },
      owner,
    )
    const revision = await siteSql(SITE_KEY)
      .prepare('SELECT id FROM revisions WHERE entry_id = ?1 AND changeset_id = ?2')
      .bind(ids.secret, other)
      .first<{ id: string }>()
    const named = [
      field(born.body, 'entry', 'id'),
      revision?.id,
      field(gone.body, 'entry', 'id'),
    ].map(String)
    const context = {
      site: { ...SITE, key: SITE_KEY },
      principal: tokenPrincipal(),
      view: 'head' as const,
      store: storeOf(env.DB, CLOCK),
      clock: CLOCK,
      client: null,
      requestId: 'req_bounded',
    }
    const bounds = { collections: ['guides'], paths: [`handbook-${tag}`], changeset: null }

    const answers = await Promise.all(
      [...named, 'rev_01JAB3XQ8ZK4M6N2P5R7S9T0VZ'].map((id) =>
        admit('describe_site', {}, context, bounds, async () => {
          throw new HollwareError('invalid_input', `No ${id}.`, 'Fix it.')
        }).then(
          () => 'answered',
          (error: Error) => error.message,
        ),
      ),
    )

    expect([
      named.map((id) => id.slice(0, 4)),
      field(staged.body, 'outcome'),
      field(trashed.body, 'outcome'),
    ]).toEqual([['ent_', 'rev_', 'ent_'], 'saved', 'trashed'])
    expect(answers).toEqual([
      ...Array.from({ length: 3 }, () => OUTSIDE.message.replace('handbook', `handbook-${tag}`)),
      'No rev_01JAB3XQ8ZK4M6N2P5R7S9T0VZ.',
    ])
  })

  it('judges an entry by its row and the moves of open ChangeSets, never by a closed one', async () => {
    const { call, owner, tag, ids, version, write } = await world()
    const made = await write({
      collection: 'guides',
      slug: `drifter-${tag}`,
      parent: `other-${tag}`,
      markdown: markdown('Drifter'),
    })
    const drifter = String(field(made.body, 'entry', 'id'))
    const changeset = String(
      field(
        (await call('create_changeset', { idempotencyKey: `move-${tag}`, title: 'Move' }, owner))
          .body,
        'changeset',
        'id',
      ),
    )
    const moved = await Promise.all(
      [
        [drifter, 1, `handbook-${tag}`],
        [ids.setup, version(ids.setup), `other-${tag}`],
      ].map(([id, at, parent]) =>
        call(
          'move_entry',
          { idempotencyKey: `move-${tag}-${id}`, id, version: at, parent, changeset },
          owner,
        ),
      ),
    )
    const context = {
      site: { ...SITE, key: SITE_KEY },
      principal: tokenPrincipal(),
      view: 'head' as const,
      store: storeOf(env.DB, CLOCK),
      clock: CLOCK,
      client: null,
      requestId: 'req_bounded',
    }
    const bounds = { collections: ['guides'], paths: [`handbook-${tag}`], changeset: null }
    const judged = () =>
      Promise.all(
        [drifter, ids.setup].map((id) =>
          admit('describe_site', {}, context, bounds, async () => {
            throw new HollwareError('invalid_input', `No ${id}.`, 'Fix it.')
          }).then(
            () => 'answered',
            (error: Error) => error.message,
          ),
        ),
      )
    const items = await siteSql(SITE_KEY)
      .prepare(
        'SELECT base_slug_path AS base, slug_path AS path FROM changeset_items WHERE changeset_id = ?1 ORDER BY base_slug_path',
      )
      .bind(changeset)
      .all<{ base: string; path: string }>()

    const staged = await judged()
    await siteSql(SITE_KEY)
      .prepare('UPDATE entries SET slug_path = ?1, parent_id = ?2 WHERE id = ?3')
      .bind(`handbook-${tag}/drifter-${tag}`, ids.handbook, drifter)
      .run()
    const movedLive = await judged()
    await siteSql(SITE_KEY)
      .prepare(
        "UPDATE changesets SET status = 'activated', activated_at = ?1, release_id = ?2 WHERE id = ?3",
      )
      .bind('2026-10-02T00:00:00.000Z', `rel_${tag}`, changeset)
      .run()
    const activated = await judged()

    const outside = OUTSIDE.message.replace('handbook', `handbook-${tag}`)
    expect([moved.map((one) => field(one.body, 'outcome')), items.results]).toEqual([
      ['moved', 'moved'],
      [
        { base: `handbook-${tag}/setup-${tag}`, path: `other-${tag}/setup-${tag}` },
        { base: `other-${tag}/drifter-${tag}`, path: `handbook-${tag}/drifter-${tag}` },
      ],
    ])
    expect({ staged, movedLive, activated }).toEqual({
      staged: [outside, outside],
      movedLive: [`No ${drifter}.`, outside],
      activated: [`No ${drifter}.`, `No ${ids.setup}.`],
    })
  })

  it('judges an entry by where it is now, not by the place an open ChangeSet edited it at', async () => {
    const { call, owner, tag, ids, write } = await world()
    const made = await write({
      collection: 'guides',
      slug: `stale-${tag}`,
      parent: `other-${tag}`,
      markdown: markdown('Stale'),
    })
    const stale = String(field(made.body, 'entry', 'id'))
    const open = async (key: string) =>
      String(
        field(
          (await call('create_changeset', { idempotencyKey: `${key}-${tag}`, title: key }, owner))
            .body,
          'changeset',
          'id',
        ),
      )
    const edits = await open('edits')
    const edited = await call(
      'update_draft',
      {
        idempotencyKey: `edit-${tag}-stale`,
        id: stale,
        version: 1,
        changeset: edits,
        markdown: markdown(`Stale ${tag} again`),
      },
      owner,
    )
    await siteSql(SITE_KEY)
      .prepare('UPDATE entries SET slug_path = ?1, parent_id = ?2 WHERE id = ?3')
      .bind(`handbook-${tag}/stale-${tag}`, ids.handbook, stale)
      .run()
    const context = {
      site: { ...SITE, key: SITE_KEY },
      principal: tokenPrincipal(),
      view: 'head' as const,
      store: storeOf(env.DB, CLOCK),
      clock: CLOCK,
      client: null,
      requestId: 'req_bounded',
    }
    const bounds = { collections: ['guides'], paths: [`handbook-${tag}`], changeset: null }
    const judged = () =>
      admit('describe_site', {}, context, bounds, async () => {
        throw new HollwareError('invalid_input', `No ${stale}.`, 'Fix it.')
      }).then(
        () => 'answered',
        (error: Error) => error.message,
      )
    const item = () =>
      siteSql(SITE_KEY)
        .prepare(
          'SELECT base_slug_path AS base, slug_path AS path FROM changeset_items WHERE entry_id = ?1 ORDER BY created_at, id',
        )
        .bind(stale)
        .all<{ base: string; path: string | null }>()

    const edit = await judged()
    const away = await call(
      'move_entry',
      {
        idempotencyKey: `move-${tag}-stale`,
        id: stale,
        version: 1,
        parent: `other-${tag}`,
        changeset: await open('away'),
      },
      owner,
    )
    const leaving = await judged()

    expect([field(edited.body, 'outcome'), field(away.body, 'outcome')]).toEqual(['saved', 'moved'])
    expect((await item()).results).toEqual([
      { base: `other-${tag}/stale-${tag}`, path: null },
      { base: `handbook-${tag}/stale-${tag}`, path: `other-${tag}/stale-${tag}` },
    ])
    expect({ edit, leaving }).toEqual({
      edit: `No ${stale}.`,
      leaving: OUTSIDE.message.replace('handbook', `handbook-${tag}`),
    })
  })
})
