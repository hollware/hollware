import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import {
  createPlaygroundHarness,
  HOLLWARE_URL,
  inSiteStore,
  seedOwnerToken,
  SITE_KEY,
} from '../../v0.1/support/harness.ts'
import {
  cron,
  eventually,
  expectOutcome,
  field,
  HELP,
  isRecord,
  openSite,
  type Site,
} from '../../v2.0/support/site.ts'

const FACTURACION = {
  contentVersion: '1.x',
  label: '1.x',
  path: '/ayuda/facturacion/',
  url: 'https://demo.hollware.com/ayuda/facturacion/',
}

const PATHS = [
  '/ayuda/cuenta/',
  '/ayuda/facturacion/',
  '/ayuda/facturacion/pagos/',
  '/ayuda/facturacion/pagos/reembolsos/',
  '/blog/cache-en-el-borde/',
] as const

function versioned(read: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(read).map(([key, answer]) => {
      const help = field(answer, 'collection') === 'help' || key.startsWith('help/')
      if (!isRecord(answer) || !help) return [key, answer]
      return [
        key,
        key.startsWith('/')
          ? { ...answer, alternates: [] }
          : { ...answer, indexing: 'index', alternates: [] },
      ]
    }),
  )
}

async function refusal(call: () => Promise<unknown>): Promise<unknown[]> {
  try {
    await call()
  } catch (error) {
    return [Reflect.get(Object(error), 'code'), error instanceof Error ? error.message : error]
  }
  throw new Error('the call did not fail')
}

function inVersion(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(inVersion)
  if (!isRecord(value)) return value
  const mapped = Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      key === 'frontmatter' ? inner : inVersion(inner),
    ]),
  )
  return value['collection'] === 'help' ? { ...mapped, contentVersion: '1.x' } : mapped
}

export function contentVersionsSuite(): void {
  const server = createPlaygroundHarness()
  let site: Site

  beforeAll(async () => {
    site = await openSite(server)
  })

  afterAll(async () => {
    await server.close()
  })

  async function addVersion(key: string, visibility: 'public' | 'unlisted' | 'private') {
    const structure = await site.agent.call('get_structure', {})
    const version = Number(structure.output['version'])
    const definition = field(structure.output, 'definition')
    const collections = field(definition, 'collections')
    const versions = field(definition, 'contentVersions')
    const family = field(versions, 'help')
    if (!isRecord(definition) || !isRecord(collections) || !isRecord(versions)) {
      throw new Error(`no definition: ${JSON.stringify(structure.output).slice(0, 600)}`)
    }
    if (!isRecord(family) || !isRecord(family['versions'])) throw new Error('help has no versions')
    const number = Number(family['next'])
    const name = `help@${number}`
    const changed = {
      ...definition,
      collections: { ...collections, [name]: collections['help'] },
      contentVersions: {
        ...versions,
        help: {
          ...family,
          next: number + 1,
          versions: {
            ...family['versions'],
            [name]: {
              key,
              label: {},
              order: number,
              copiedFrom: null,
              maintenance: 'supported',
              visibility,
              indexing: null,
              state: 'ready',
            },
          },
        },
      },
    }
    expectOutcome(await site.agent.call('update_site', { version, definition: changed }), 'updated')
  }

  async function writeIn(contentVersion: string, slug: string, title: string) {
    const created = await eventually(
      () =>
        site.agent.call('create_draft', {
          collection: 'help',
          contentVersion,
          locale: 'es',
          slug,
          markdown: `---\ntitle: ${title}\n---\n\nTexto de ${title}.\n`,
        }),
      (answer) => answer.output['outcome'] === 'saved',
    )
    expectOutcome(created, 'saved')
    return {
      id: String(field(created.output, 'entry', 'id')),
      version: Number(field(created.output, 'entry', 'version')),
    }
  }

  async function publishIn(contentVersion: string, slug: string, title: string) {
    expectOutcome(
      await site.agent.call('publish', await writeIn(contentVersion, slug, title)),
      'published',
    )
  }

  async function reads(): Promise<Record<string, unknown>> {
    const rpc = await site.rpc()
    const read: Record<string, unknown> = {}
    for (const page of HELP) {
      read[`help/es/${page.slug}`] = await rpc.getEntry(SITE_KEY, 'help', page.slug, 'es', {
        formats: ['markdown', 'html'],
      })
    }
    for (const path of PATHS) read[path] = await rpc.resolvePath(SITE_KEY, path)
    return read
  }

  describe('AC-2.1-1: enabling versions on a collection changes no URL', () => {
    it('answers every resolvePath and getEntry as before, plus the version it read', async () => {
      const before = await reads()

      expectOutcome(
        await site.agent.call('enable_content_versions', { collection: 'help', key: '1.x' }),
        'updated',
      )
      const after = await eventually(reads, (read) =>
        Object.values(read).some((answer) => field(answer, 'entry', 'contentVersion') === '1.x'),
      )

      expect(after).toEqual(versioned(Object(inVersion(before))))
      expect(field(after, '/ayuda/facturacion/pagos/reembolsos/')).toEqual({
        outcome: 'ok',
        collection: 'help',
        contentVersion: '1.x',
        locale: 'es',
        slug: 'reembolsos',
        path: '/ayuda/facturacion/pagos/reembolsos/',
        alternates: [],
      })
    })

    it('reads the version over MCP, and refuses a write that names none', async () => {
      const read = await site.agent.call('get_entry', {
        collection: 'help',
        locale: 'es',
        slug: 'cuenta',
      })
      const write = await site.agent.call('create_draft', {
        collection: 'help',
        locale: 'es',
        slug: 'contacto',
        markdown: '---\ntitle: Contacto\n---\n\nTexto de Contacto.\n',
      })

      expect([
        field(read.output, 'entry', 'collection'),
        field(read.output, 'entry', 'contentVersion'),
      ]).toEqual(['help', '1.x'])
      expect([write.isError, write.output['code']]).toEqual([true, 'invalid_input'])
    })
  })

  describe('AC-2.1-2: a page missing in a version answers not_found with the versions that have it', () => {
    it('answers resolvePath and getEntry of a page 2.x lacks with where 1.x has it', async () => {
      await addVersion('2.x', 'public')
      await publishIn('2.x', 'cuenta', 'Cuenta en 2.x')
      const rpc = await site.rpc()

      const resolved = await rpc.resolvePath(SITE_KEY, '/ayuda/2.x/facturacion/')
      const read = await rpc.getEntry(SITE_KEY, 'help', 'facturacion', 'es', {
        contentVersion: '2.x',
      })

      expect(resolved).toEqual({
        outcome: 'not_found',
        contentVersion: '2.x',
        alternates: [FACTURACION],
      })
      expect(read).toEqual({ outcome: 'not_found', alternates: [FACTURACION] })
    })
  })

  describe('AC-2.1-3: an unlisted version is read by its URL only, a private one only in a preview', () => {
    it('leaves an unlisted version out of search and listings, and reads it by its path and its key', async () => {
      await addVersion('3.x', 'unlisted')
      await publishIn('3.x', 'cuenta', 'Cuenta oculta')
      const rpc = await site.rpc()

      const searched = await rpc.search(SITE_KEY, 'oculta')
      const asked = await rpc.search(SITE_KEY, 'oculta', {
        collection: 'help',
        contentVersion: '3.x',
      })
      const listed = await rpc.listEntries(SITE_KEY, 'help', { locale: 'es', limit: 100 })
      const resolved = await rpc.resolvePath(SITE_KEY, '/ayuda/3.x/cuenta/')

      expect(searched.results).toEqual([])
      expect(asked.results.map(({ entry }) => [entry.collection, entry.contentVersion])).toEqual([
        ['help', '3.x'],
      ])
      expect([...new Set(listed.entries.map((entry) => entry.contentVersion))]).toEqual(['1.x'])
      expect(resolved).toMatchObject({
        outcome: 'ok',
        collection: 'help',
        contentVersion: '3.x',
        path: '/ayuda/3.x/cuenta/',
      })
    })

    it('refuses a private version over RPC and HTTP, and serves it in a preview', async () => {
      await addVersion('4.x', 'private')
      const draft = await writeIn('4.x', 'cuenta', 'Cuenta privada')
      const rpc = await site.rpc()
      const token = await seedOwnerToken(server)
      const link = new URL(
        String((await site.agent.call('preview_entry', { id: draft.id })).output['url']),
      )
      const redeemed = await server.fetch(`${HOLLWARE_URL}/v1/preview/redeem`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          ticket: link.searchParams.get('hollware-preview'),
          origin: link.origin,
        }),
      })
      const session = String(field(await redeemed.json(), 'session'))
      const overHttp = async (preview: boolean) => {
        const answer = await server.fetch(`${HOLLWARE_URL}/v1/help/es/cuenta?contentVersion=4.x`, {
          headers: {
            authorization: `Bearer ${token}`,
            ...(preview
              ? { 'hollware-preview-session': session, 'hollware-preview-origin': link.origin }
              : {}),
          },
        })
        const body = await answer.json()
        return [answer.status, field(body, 'code') ?? field(body, 'entry', 'contentVersion')]
      }

      expect(
        await refusal(async () =>
          rpc.getEntry(SITE_KEY, 'help', 'cuenta', 'es', { contentVersion: '4.x' }),
        ),
      ).toEqual(['unknown_content_version', 'The collection "help" has no version "4.x".'])
      const asUnknown = {
        outcome: 'redirect',
        collection: 'help',
        contentVersion: '1.x',
        locale: 'es',
        path: '/ayuda/cuenta/',
        slug: 'cuenta',
      }
      expect([
        await rpc.resolvePath(SITE_KEY, '/ayuda/4.x/cuenta/'),
        await rpc.resolvePath(SITE_KEY, '/ayuda/8.x/cuenta/'),
      ]).toEqual([asUnknown, asUnknown])
      expect(await overHttp(false)).toEqual([404, 'unknown_content_version'])
      expect(await overHttp(true)).toEqual([200, '4.x'])
    })
  })

  describe('AC-2.1-4: the cursor of a version is of that version only', () => {
    it('pages 1.x with its cursor, and answers invalid_input for it on 2.x', async () => {
      const rpc = await site.rpc()

      const first = await rpc.listEntries(SITE_KEY, 'help', { locale: 'es', limit: 1 })
      const cursor = first.nextCursor ?? ''
      const next = await rpc.listEntries(SITE_KEY, 'help', { locale: 'es', limit: 1, cursor })

      expect(next.entries.map((entry) => entry.contentVersion)).toEqual(['1.x'])
      expect(
        await refusal(async () =>
          rpc.listEntries(SITE_KEY, 'help', {
            locale: 'es',
            limit: 1,
            cursor,
            contentVersion: '2.x',
          }),
        ),
      ).toEqual(['invalid_input', 'The cursor is not valid for this listing.'])
    })
  })

  describe('AC-2.1-5: an archived version refuses every write over MCP', () => {
    it('answers archived to each operation that writes an entry of it, in place or in a ChangeSet', async () => {
      expectOutcome(
        await site.agent.call('create_content_version', { collection: 'help', key: '5.x' }),
        'updated',
      )
      const draft = await writeIn('5.x', 'borrador', 'Borrador')
      const live = await writeIn('5.x', 'publicada', 'Publicada')
      expectOutcome(await site.agent.call('publish', live), 'published')
      expectOutcome(
        await site.agent.call('update_content_version', {
          collection: 'help',
          contentVersion: '5.x',
          maintenance: 'archived',
        }),
        'updated',
      )
      const changeset = String(
        field(
          (await site.agent.call('create_changeset', { title: 'Tarde' })).output,
          'changeset',
          'id',
        ),
      )
      const markdown = '---\ntitle: Otra vez\n---\n\nOtra vez.\n'

      const answers = [
        await site.agent.call('create_draft', {
          collection: 'help',
          contentVersion: '5.x',
          locale: 'es',
          slug: 'nueva',
          markdown,
        }),
        await site.agent.call('update_draft', { ...draft, markdown }),
        await site.agent.call('update_draft', { ...draft, markdown, changeset }),
        await site.agent.call('insert_section', {
          id: draft.id,
          after: null,
          markdown: '## Otra\n\nTexto.\n',
        }),
        await site.agent.call('publish', draft),
        await site.agent.call('move_entry', { ...draft, slug: 'movida' }),
        await site.agent.call('unpublish', { id: live.id }),
        await site.agent.call('delete_entry', draft),
      ]

      expect(answers.map((answer) => [answer.isError, answer.output['code']])).toEqual(
        Array.from({ length: 8 }, () => [true, 'archived']),
      )
    })
  })

  describe('AC-2.1-6: copying a version resumes after a step that throws, and stays invisible until ready', () => {
    it('copies 120 published pages with their pageKey and section ids, and reads them once ready', async () => {
      for (let index = 1; index <= 120; index += 1) {
        const slug = `pagina-${String(index).padStart(3, '0')}`
        await publishIn('1.x', slug, `Página ${index}`)
      }
      await inSiteStore(server, SITE_KEY, [
        {
          query: `CREATE TRIGGER copy_breaks BEFORE INSERT ON entries
            WHEN NEW.collection LIKE 'help@%' AND NEW.slug = 'pagina-075'
            BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`,
          params: [],
        },
      ])
      const started = expectOutcome(
        await site.agent.call('create_content_version', {
          collection: 'help',
          key: '6.x',
          mode: 'published',
        }),
        'preparing',
      )
      const id = String(field(started.output, 'receipt', 'id'))
      const operation = async () =>
        field((await site.agent.call('get_operation', { id })).output, 'operation')
      const rpc = await site.rpc()

      const stuck = await eventually(
        operation,
        (read) =>
          field(read, 'progress', 'copied') === 50 && field(read, 'progress', 'retries') === 1,
      )
      const asUnknown = {
        outcome: 'redirect',
        collection: 'help',
        contentVersion: '1.x',
        locale: 'es',
        path: '/ayuda/pagina-001/',
        slug: 'pagina-001',
      }
      const hidden = [
        await refusal(async () =>
          rpc.getEntry(SITE_KEY, 'help', 'pagina-001', 'es', { contentVersion: '6.x' }),
        ),
        await rpc.resolvePath(SITE_KEY, '/ayuda/6.x/pagina-001/'),
        await rpc.resolvePath(SITE_KEY, '/ayuda/9.x/pagina-001/'),
      ]
      await inSiteStore(server, SITE_KEY, [
        { query: 'DROP TRIGGER copy_breaks', params: [] },
        {
          query: "UPDATE jobs SET updated_at = '2000-01-01T00:00:00.000Z' WHERE state = 'running'",
          params: [],
        },
      ])
      await cron(server)
      const ended = await eventually(operation, (read) => field(read, 'state') === 'succeeded')
      const [kept] = await inSiteStore(server, SITE_KEY, [
        {
          query: `SELECT count(*) AS pages, sum(t.page_key = s.page_key) AS keys,
              sum((SELECT group_concat(section_id) FROM revision_sections WHERE revision_id = s.published_rev)
                IS (SELECT group_concat(section_id) FROM revision_sections WHERE revision_id = t.published_rev))
                AS sections
            FROM entries s JOIN entries t ON t.site_id = s.site_id AND t.locale = s.locale
              AND t.slug = s.slug AND t.collection = (SELECT target FROM jobs
                WHERE operation_id = ?1)
            WHERE s.site_id = ?2 AND s.collection = 'help' AND s.status = 'published'
              AND t.status = 'published'`,
          params: [id, SITE_KEY],
        },
      ])
      const read = await eventually(
        async () => {
          try {
            return await rpc.getEntry(SITE_KEY, 'help', 'pagina-075', 'es', {
              contentVersion: '6.x',
            })
          } catch {
            return null
          }
        },
        (answer) => answer?.outcome === 'ok',
      )

      expect([field(stuck, 'state'), field(stuck, 'progress')]).toEqual([
        'running',
        {
          phase: 'entries',
          copied: 50,
          done: 50,
          total: 124,
          job: 'running',
          retries: 1,
          cancelRequestedAt: null,
        },
      ])
      expect(hidden).toEqual([
        ['unknown_content_version', 'The collection "help" has no version "6.x".'],
        asUnknown,
        asUnknown,
      ])
      expect([field(ended, 'answer', 'outcome'), field(ended, 'progress')]).toEqual([
        'updated',
        {
          phase: 'finish',
          copied: 124,
          done: 124,
          total: 124,
          job: 'done',
          retries: 0,
          cancelRequestedAt: null,
        },
      ])
      expect(kept).toEqual([{ pages: 124, keys: 124, sections: 124 }])
      expect(field(read, 'entry', 'contentVersion')).toBe('6.x')
    })
  })

  describe('AC-2.1-7: promoting a version is one activation, and its rollback brings all of it back', () => {
    async function states(): Promise<unknown> {
      const structure = await site.agent.call('get_structure', {})
      const family = field(structure.output, 'definition', 'contentVersions', 'help')
      if (!isRecord(family) || !isRecord(family['versions']))
        throw new Error('help has no versions')
      return {
        aliases: family['aliases'],
        maintenance: Object.fromEntries(
          Object.values(family['versions']).map((version) => [
            field(version, 'key'),
            field(version, 'maintenance'),
          ]),
        ),
      }
    }

    async function resolved(): Promise<unknown[]> {
      const rpc = await site.rpc()
      const read: unknown[] = []
      for (const path of ['/ayuda/cuenta/', '/ayuda/facturacion/']) {
        const answer = await rpc.resolvePath(SITE_KEY, path)
        read.push([path, answer.outcome, field(answer, 'contentVersion'), field(answer, 'path')])
      }
      return read
    }

    it('publishes 7.x, moves stable to it and deprecates 2.x at once, redirects the old clean paths, and rolls back', async () => {
      expectOutcome(
        await site.agent.call('create_content_version', { collection: 'help', key: '7.x' }),
        'updated',
      )
      const before = { states: await states(), resolved: await resolved() }
      const changeset = String(
        field(
          (await site.agent.call('create_changeset', { title: 'Promover 7.x' })).output,
          'changeset',
          'id',
        ),
      )
      const written = await site.agent.call('create_draft', {
        collection: 'help',
        contentVersion: '7.x',
        locale: 'es',
        slug: 'cuenta',
        markdown: '---\ntitle: Cuenta en 7.x\n---\n\nTexto de Cuenta en 7.x.\n',
        changeset,
      })
      const recorded = [
        await site.agent.call('update_content_version', {
          collection: 'help',
          contentVersion: '7.x',
          maintenance: 'supported',
          changeset,
        }),
        await site.agent.call('set_content_version_alias', {
          collection: 'help',
          alias: 'stable',
          contentVersion: '7.x',
          changeset,
        }),
        await site.agent.call('update_content_version', {
          collection: 'help',
          contentVersion: '2.x',
          maintenance: 'deprecated',
          changeset,
        }),
      ].map((answer) => answer.output['outcome'])
      const waiting = { states: await states(), resolved: await resolved() }
      const asked = await site.agent.call('request_review', { changeset })
      const shown = (await site.agent.call('get_changeset', { id: changeset })).output
      const seen = {
        generation: field(shown, 'changeset', 'generation'),
        hash: field(shown, 'hash'),
        base: field(shown, 'base'),
      }
      const approved = await site.person.call('approve_review', {
        id: field(asked.output, 'changesetReview', 'id'),
        seen,
      })
      const activated = await site.person.call('activate_changeset', {
        id: changeset,
        generation: seen.generation,
      })
      const live = { states: await states(), resolved: await resolved() }
      const listed = await site.agent.call('list_releases', {})
      const back = await site.person.call('rollback_release', {
        id: field(activated, 'release', 'previousId'),
        seen: listed.output['base'],
      })
      const after = { states: await states(), resolved: await resolved() }

      expectOutcome(written, 'saved')
      expect(recorded).toEqual(['recorded', 'recorded', 'recorded'])
      expect(waiting).toEqual(before)
      expect(field(shown, 'versions')).toEqual([
        { collection: 'help', contentVersion: '7.x', alias: 'stable', was: '1.x' },
        {
          collection: 'help',
          contentVersion: '2.x',
          field: 'maintenance',
          value: 'deprecated',
          was: 'supported',
        },
        {
          collection: 'help',
          contentVersion: '7.x',
          field: 'maintenance',
          value: 'supported',
          was: 'prerelease',
        },
      ])
      expect([approved['outcome'], activated['outcome'], back['outcome']]).toEqual([
        'approved',
        'activated',
        'rolled_back',
      ])
      expect(before).toEqual({
        states: {
          aliases: { stable: '1.x' },
          maintenance: {
            '1.x': 'supported',
            '2.x': 'supported',
            '3.x': 'supported',
            '4.x': 'supported',
            '5.x': 'archived',
            '6.x': 'prerelease',
            '7.x': 'prerelease',
          },
        },
        resolved: [
          ['/ayuda/cuenta/', 'ok', '1.x', '/ayuda/cuenta/'],
          ['/ayuda/facturacion/', 'ok', '1.x', '/ayuda/facturacion/'],
        ],
      })
      expect(live).toEqual({
        states: {
          aliases: { stable: '7.x' },
          maintenance: {
            '1.x': 'supported',
            '2.x': 'deprecated',
            '3.x': 'supported',
            '4.x': 'supported',
            '5.x': 'archived',
            '6.x': 'prerelease',
            '7.x': 'supported',
          },
        },
        resolved: [
          ['/ayuda/cuenta/', 'ok', '7.x', '/ayuda/cuenta/'],
          ['/ayuda/facturacion/', 'redirect', '1.x', '/ayuda/1.x/facturacion/'],
        ],
      })
      expect(after).toEqual(before)
    })
  })

  describe('AC-2.1-8: deleting a version leaves its paths redirecting, never a silent 404', () => {
    it('redirects each page of 6.x to the page of 1.x with its pageKey, and of 3.x to a path, and refuses the default', async () => {
      const rpc = await site.rpc()
      const before = await rpc.resolvePath(SITE_KEY, '/ayuda/6.x/facturacion/pagos/reembolsos/')

      const refused = await site.agent.call('delete_content_version', {
        collection: 'help',
        contentVersion: '1.x',
        redirectTo: '2.x',
      })
      const byKey = await site.agent.call('delete_content_version', {
        collection: 'help',
        contentVersion: '6.x',
        redirectTo: '1.x',
      })
      const byPath = await site.agent.call('delete_content_version', {
        collection: 'help',
        contentVersion: '3.x',
        redirectTo: '/ayuda/cuenta/',
      })
      const moved = await eventually(
        async () => [
          await rpc.resolvePath(SITE_KEY, '/ayuda/6.x/facturacion/pagos/reembolsos/'),
          await rpc.resolvePath(SITE_KEY, '/ayuda/6.x/pagina-001/'),
          await rpc.resolvePath(SITE_KEY, '/ayuda/3.x/cuenta/'),
        ],
        (answers) => answers.every((answer) => answer.outcome === 'redirect'),
      )
      const gone = [
        await refusal(async () =>
          rpc.getEntry(SITE_KEY, 'help', 'pagina-001', 'es', { contentVersion: '6.x' }),
        ),
        await refusal(async () => rpc.search(SITE_KEY, 'Página', { contentVersion: '6.x' })),
      ]
      const problems = field(refused.output, 'problems')

      expect([
        refused.isError,
        Array.isArray(problems) ? field(problems[0], 'message') : null,
      ]).toEqual([true, 'is the default version, which stable names'])
      expect([byKey.output['outcome'], byPath.output['outcome']]).toEqual(['updated', 'updated'])
      expect(before).toMatchObject({ outcome: 'ok', contentVersion: '6.x' })
      expect(moved).toEqual([
        {
          outcome: 'redirect',
          collection: 'help',
          contentVersion: '1.x',
          locale: 'es',
          slug: 'reembolsos',
          path: '/ayuda/facturacion/pagos/reembolsos/',
        },
        {
          outcome: 'redirect',
          collection: 'help',
          contentVersion: '1.x',
          locale: 'es',
          slug: 'pagina-001',
          path: '/ayuda/pagina-001/',
        },
        {
          outcome: 'redirect',
          collection: 'help',
          contentVersion: '1.x',
          locale: 'es',
          slug: 'cuenta',
          path: '/ayuda/cuenta/',
        },
      ])
      expect(gone).toEqual([
        ['unknown_content_version', 'The collection "help" has no version "6.x".'],
        ['unknown_content_version', 'No collection of the site has a version "6.x".'],
      ])
    })
  })

  describe('AC-2.1-9: restoring a version to a release touches that version only', () => {
    async function republish(contentVersion: string, title: string) {
      const read = await site.agent.call('get_entry', {
        collection: 'help',
        contentVersion,
        locale: 'es',
        slug: 'cuenta',
      })
      const saved = await site.agent.call('update_draft', {
        id: field(read.output, 'entry', 'id'),
        version: field(read.output, 'entry', 'version'),
        markdown: `---\ntitle: ${title}\n---\n\nTexto de ${title}.\n`,
      })
      expectOutcome(
        await site.agent.call('publish', {
          id: field(saved.output, 'entry', 'id'),
          version: field(saved.output, 'entry', 'version'),
        }),
        'published',
      )
    }

    async function titles(): Promise<unknown[]> {
      const rpc = await site.rpc()
      const read: unknown[] = []
      for (const contentVersion of ['1.x', '2.x']) {
        const answer = await rpc.getEntry(SITE_KEY, 'help', 'cuenta', 'es', { contentVersion })
        read.push(field(answer, 'entry', 'frontmatter', 'title'))
      }
      return read
    }

    it('brings the pages of 2.x back to the release, keeps what 1.x published since, and is for a person only', async () => {
      const releases = field((await site.agent.call('list_releases', {})).output, 'releases')
      const release = Array.isArray(releases) ? field(releases[0], 'id') : null
      const before = await titles()
      await republish('2.x', 'Cuenta en 2.x, otra vez')
      await republish('1.x', 'Cuenta en 1.x, otra vez')
      const edited = await eventually(titles, (read) => read[1] === 'Cuenta en 2.x, otra vez')
      const input = { collection: 'help', contentVersion: '2.x', release }

      const byAgent = await site.agent.call('restore_content_version', input)
      const restored = await site.person.call('restore_content_version', input)
      const after = await eventually(titles, (read) => read[1] === before[1])

      expect([byAgent.isError, byAgent.output['code']]).toEqual([true, 'insufficient_scope'])
      expect(restored['outcome']).toBe('restored')
      expect(edited).toEqual(['Cuenta en 1.x, otra vez', 'Cuenta en 2.x, otra vez'])
      expect(after).toEqual(['Cuenta en 1.x, otra vez', before[1]])
    })
  })

  describe('AC-2.1-10: comparing two versions names the pages one lacks, what changed and what is identical', () => {
    it('marks the pages a fix applies to as is, and the sections and fields of the ones that differ', async () => {
      const started = expectOutcome(
        await site.agent.call('create_content_version', {
          collection: 'help',
          key: '9.x',
          mode: 'published',
        }),
        'preparing',
      )
      const id = String(field(started.output, 'receipt', 'id'))
      await eventually(
        async () => field((await site.agent.call('get_operation', { id })).output, 'operation'),
        (read) => field(read, 'state') === 'succeeded',
      )
      const read = await eventually(
        () =>
          site.agent.call('get_entry', {
            collection: 'help',
            contentVersion: '9.x',
            locale: 'es',
            slug: 'cuenta',
            formats: ['markdown'],
          }),
        (answer) => answer.output['outcome'] === 'ok',
      )
      const markdown = String(field(read.output, 'entry', 'markdown'))
      const saved = await site.agent.call('update_draft', {
        id: field(read.output, 'entry', 'id'),
        version: field(read.output, 'entry', 'version'),
        markdown: `${markdown.replace(/^title: .*$/m, 'title: Cuenta en 9.x')}\n## Seguridad\n\nLa clave nueva.\n`,
      })
      expectOutcome(
        await site.agent.call('publish', {
          id: field(saved.output, 'entry', 'id'),
          version: field(saved.output, 'entry', 'version'),
        }),
        'published',
      )
      await publishIn('9.x', 'novedades-9', 'Novedades de 9.x')
      await publishIn('1.x', 'solo-en-1', 'Solo en 1.x')
      const compare = async (input: Record<string, unknown>) =>
        (
          await site.agent.call('compare_content_versions', {
            collection: 'help',
            from: '1.x',
            to: '9.x',
            locale: 'es',
            ...input,
          })
        ).output
      const identical: unknown[] = []
      let cursor: unknown = null
      do {
        const page = await compare({
          only: 'identical',
          limit: 100,
          ...(cursor === null ? {} : { cursor }),
        })
        const listed = field(page, 'identical')
        if (Array.isArray(listed)) identical.push(...listed)
        cursor = field(page, 'nextCursor')
      } while (cursor !== null)

      const onlyIn = await compare({ only: 'onlyIn' })
      const changed = await compare({ only: 'changed' })
      const listed = field(changed, 'changed')
      const sections = Array.isArray(listed) ? field(listed[0], 'sections') : null

      expect(field(onlyIn, 'onlyIn')).toEqual({
        from: [expect.objectContaining({ slug: 'solo-en-1', path: '/ayuda/solo-en-1/' })],
        to: [expect.objectContaining({ slug: 'novedades-9', path: '/ayuda/9.x/novedades-9/' })],
      })
      expect(listed).toEqual([
        expect.objectContaining({
          locale: 'es',
          from: expect.objectContaining({ slug: 'cuenta', path: '/ayuda/cuenta/' }),
          to: expect.objectContaining({ slug: 'cuenta', path: '/ayuda/9.x/cuenta/' }),
          fields: ['title'],
        }),
      ])
      expect(sections).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ heading: 'Seguridad', change: 'added' }),
        ]),
      )
      expect(identical).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            from: expect.objectContaining({ slug: 'facturacion', path: '/ayuda/facturacion/' }),
            to: expect.objectContaining({ slug: 'facturacion', path: '/ayuda/9.x/facturacion/' }),
          }),
        ]),
      )
      expect(identical.map((page) => field(page, 'from', 'slug'))).not.toContain('cuenta')
      expect(identical.length).toBeGreaterThan(100)
    })
  })

  describe('AC-2.1-11: a fix ported to other versions merges where it can and waits where a version diverged', () => {
    const PORTAR = (usage: string) =>
      `---\ntitle: Portar\n---\n\nUna página para portar.\n\n## Uso\n\n${usage}\n\n## Límites\n\nSobre los límites.\n`

    async function copied(key: string, from: string) {
      const started = expectOutcome(
        await site.agent.call('create_content_version', {
          collection: 'help',
          key,
          from,
          mode: 'published',
        }),
        'preparing',
      )
      const id = String(field(started.output, 'receipt', 'id'))
      await eventually(
        async () => field((await site.agent.call('get_operation', { id })).output, 'operation'),
        (read) => field(read, 'state') === 'succeeded',
      )
    }

    async function rewrite(contentVersion: string, usage: string) {
      const read = await eventually(
        () =>
          site.agent.call('get_entry', {
            collection: 'help',
            contentVersion,
            locale: 'es',
            slug: 'portar',
          }),
        (answer) => answer.output['outcome'] === 'ok',
      )
      const saved = await site.agent.call('update_draft', {
        id: field(read.output, 'entry', 'id'),
        version: field(read.output, 'entry', 'version'),
        markdown: PORTAR(usage),
      })
      expectOutcome(
        await site.agent.call('publish', {
          id: field(saved.output, 'entry', 'id'),
          version: field(saved.output, 'entry', 'version'),
        }),
        'published',
      )
      return String(field(read.output, 'entry', 'id'))
    }

    it('ports a fix of 11.x to 1.x and 12.x in one ChangeSet, settles the conflict of 12.x and puts both live', async () => {
      const created = await site.agent.call('create_draft', {
        collection: 'help',
        contentVersion: '1.x',
        locale: 'es',
        slug: 'portar',
        markdown: PORTAR('Sobre el uso.'),
      })
      expectOutcome(
        await site.agent.call('publish', {
          id: field(created.output, 'entry', 'id'),
          version: field(created.output, 'entry', 'version'),
        }),
        'published',
      )
      await copied('11.x', '1.x')
      await copied('12.x', '11.x')
      const diverged = await rewrite('12.x', 'Sobre el uso en 12.x.')
      const fixed = await rewrite('11.x', 'Sobre el buen uso.')
      const revisions = await site.agent.call('list_revisions', { id: fixed, limit: 1 })
      const listed = field(revisions.output, 'revisions')
      const revision = Array.isArray(listed) ? field(listed[0], 'id') : null
      const changeset = String(
        field(
          (await site.agent.call('create_changeset', { title: 'Portar el arreglo' })).output,
          'changeset',
          'id',
        ),
      )

      const ported = (
        await site.agent.call('port_change', { revision, to: ['1.x', '12.x'], changeset })
      ).output
      const waits = (await site.agent.call('request_review', { changeset })).output
      const shown = (await site.agent.call('get_changeset', { id: changeset, item: diverged }))
        .output
      const items = field(shown, 'items')
      const conflicts = Array.isArray(items) ? field(items[0], 'port', 'conflicts') : null
      const section = Array.isArray(conflicts) ? field(conflicts[0], 'id') : null
      const resolved = (
        await site.agent.call('resolve_item', {
          id: changeset,
          item: diverged,
          generation: field(shown, 'changeset', 'generation'),
          resolutions: [{ kind: 'section', id: section, take: 'theirs' }],
        })
      ).output
      const asked = await site.agent.call('request_review', { changeset })
      const now = (await site.agent.call('get_changeset', { id: changeset })).output
      const seen = {
        generation: field(now, 'changeset', 'generation'),
        hash: field(now, 'hash'),
        base: field(now, 'base'),
      }
      const approved = await site.person.call('approve_review', {
        id: field(asked.output, 'changesetReview', 'id'),
        seen,
      })
      const activated = await site.person.call('activate_changeset', {
        id: changeset,
        generation: seen.generation,
      })
      const rpc = await site.rpc()
      const live: unknown[] = []
      for (const contentVersion of ['1.x', '11.x', '12.x']) {
        const read = await rpc.getEntry(SITE_KEY, 'help', 'portar', 'es', {
          contentVersion,
          formats: ['markdown'],
        })
        live.push(field(read, 'entry', 'markdown'))
      }

      expect([
        field(ported, 'outcome'),
        field(ported, 'ported'),
        field(ported, 'missing'),
        field(ported, 'archived'),
      ]).toEqual([
        'ported',
        [expect.objectContaining({ collection: 'help', contentVersion: '1.x', slug: 'portar' })],
        [],
        [],
      ])
      expect(field(ported, 'conflicts')).toEqual([
        {
          entry: expect.objectContaining({ id: diverged, contentVersion: '12.x' }),
          conflicts: [
            expect.objectContaining({
              kind: 'section',
              base: '## Uso\n\nSobre el uso.\n\n',
              ours: '## Uso\n\nSobre el uso en 12.x.\n\n',
              theirs: '## Uso\n\nSobre el buen uso.\n\n',
            }),
          ],
        },
      ])
      expect([field(waits, 'outcome'), field(waits, 'failedEntry')]).toEqual([
        'unresolved',
        diverged,
      ])
      expect(field(resolved, 'outcome')).toBe('resolved')
      expect([approved['outcome'], activated['outcome']]).toEqual(['approved', 'activated'])
      expect(live).toEqual([
        PORTAR('Sobre el buen uso.'),
        PORTAR('Sobre el buen uso.'),
        PORTAR('Sobre el buen uso.'),
      ])
    })
  })
}
