import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { OPERATIONS, withImplied } from '../../../../packages/core/src/index.ts'
import { contentFixture } from '../../../fixtures/content.ts'
import {
  agentWith,
  createPlaygroundHarness,
  seedToken,
  SITE_KEY,
} from '../../v0.1/support/harness.ts'
import {
  cron,
  entryNamed,
  eventually,
  expectOutcome,
  field,
  isRecord,
  openSite,
  post,
  publishDirectly,
  scheduledRuns,
  type Site,
} from './site.ts'

const REWRITTEN = 'Rewritten in a ChangeSet, which the site shows only once it goes live.'

function rewritten(locale: 'en' | 'es', slug: string): string {
  return `${contentFixture(`blog/${locale}/${slug}.md`)}\n${REWRITTEN}\n`
}

export function changesetSuite(): void {
  const server = createPlaygroundHarness()
  let site: Site
  let changeset = ''
  let beforeLive = ''
  let other = ''

  beforeAll(async () => {
    site = await openSite(server)
  })

  afterAll(async () => {
    await server.close()
  })

  async function read(id = changeset) {
    return (await site.agent.call('get_changeset', { id })).output
  }

  async function seen(id = changeset) {
    const shown = await read(id)
    return {
      generation: field(shown, 'changeset', 'generation'),
      hash: field(shown, 'hash'),
      base: field(shown, 'base'),
    }
  }

  async function approve(id = changeset): Promise<number> {
    const asked = await site.agent.call('request_review', { changeset: id })
    if (!['pending_review', 'conflict'].includes(String(asked.output['outcome']))) {
      throw new Error(`no review: ${JSON.stringify(asked.output)}`)
    }
    const approved = await site.person.call('approve_review', {
      id: field(asked.output, 'changesetReview', 'id'),
      seen: await seen(id),
    })
    if (approved['outcome'] !== 'approved') {
      throw new Error(`not approved: ${JSON.stringify(approved)}`)
    }
    return Number(field(await read(id), 'changeset', 'generation'))
  }

  async function openChangeset(title: string): Promise<string> {
    const opened = await site.agent.call('create_changeset', { title })
    const id = field(opened.output, 'changeset', 'id')
    if (typeof id !== 'string') throw new Error(`no ChangeSet: ${JSON.stringify(opened.output)}`)
    return id
  }

  async function edit(id: string, locale: 'en' | 'es', slug: string, markdown: string) {
    const entry = await entryNamed(site.agent, 'blog', locale, slug, id)
    expectOutcome(
      await site.agent.call('update_draft', { ...entry, markdown, changeset: id }),
      'saved',
    )
  }

  describe(`AC-2.0-1: an agent changes five entries and a redirect in a ChangeSet, and the site publishes none of it`, () => {
    it('keeps every read of the site, over RPC and its pages, as it was', async () => {
      const before = await site.published()
      changeset = await openChangeset('Rewrite the caching posts')

      await edit(changeset, 'en', 'edge-caching-basics', rewritten('en', 'edge-caching-basics'))
      await edit(changeset, 'es', 'cache-en-el-borde', rewritten('es', 'cache-en-el-borde'))
      await edit(
        changeset,
        'en',
        'one-deployment-many-sites',
        rewritten('en', 'one-deployment-many-sites'),
      )
      expectOutcome(
        await site.agent.call('create_draft', {
          collection: 'blog',
          locale: 'en',
          slug: 'written-in-a-changeset',
          markdown: post('Written in a ChangeSet', 'written-in-a-changeset'),
          changeset,
        }),
        'saved',
      )
      const refunds = await entryNamed(site.agent, 'help', 'es', 'reembolsos')
      expectOutcome(
        await site.agent.call('move_entry', { ...refunds, slug: 'devoluciones', changeset }),
        'moved',
      )
      const planned = await site.agent.call('list_redirects', { changeset })
      const changes = (await read())['items']

      expect(
        Array.isArray(changes)
          ? changes
              .map(
                (item) =>
                  `${String(field(item, 'entry', 'slug'))} ${String(field(item, 'changes'))}`,
              )
              .toSorted()
          : changes,
      ).toEqual([
        'cache-en-el-borde edited',
        'devoluciones moved',
        'edge-caching-basics edited',
        'one-deployment-many-sites edited',
        'written-in-a-changeset created',
      ])
      expect(
        (Array.isArray(planned.output['redirects']) ? planned.output['redirects'] : []).map(
          (redirect: unknown) => [field(redirect, 'fromPath'), field(redirect, 'toPath')],
        ),
      ).toEqual([
        ['/ayuda/facturacion/pagos/reembolsos/', '/ayuda/facturacion/pagos/devoluciones/'],
      ])
      expect(await site.published()).toBe(before)
    })
  })

  describe(`AC-2.0-15: a published page is never left linking to one taken off the site`, () => {
    it('names the pages that link to it before anything is taken off, directly or in a ChangeSet', async () => {
      const before = await site.published()
      const target = await entryNamed(site.agent, 'blog', 'es', 'cache-en-el-borde')
      const slugsOf = (referrers: unknown) =>
        (Array.isArray(referrers) ? referrers : []).map((referrer) =>
          field(referrer, 'entry', 'slug'),
        )

      const direct = await site.agent.call('unpublish', { id: target.id })
      const cleanup = await openChangeset('Take a post off')
      expectOutcome(
        await site.agent.call('unpublish', { id: target.id, changeset: cleanup }),
        'unpublished',
      )
      const planned = field(await read(cleanup), 'referrers')
      expectOutcome(await site.agent.call('abandon_changeset', { id: cleanup }), 'abandoned')

      expect(direct.output['outcome']).toBe('needs_acknowledgement')
      expect(slugsOf(direct.output['referrers'])).toEqual(['del-borrador-a-publicado'])
      expect(slugsOf(planned)).toEqual(['del-borrador-a-publicado'])
      expect(await site.published()).toBe(before)
    })
  })

  describe(`AC-2.0-2: no agent approves, activates or rolls back, whatever its scopes`, () => {
    it('refuses the owner’s own token with every scope, and the site stays as it was', async () => {
      const before = await site.published()
      const asked = expectOutcome(
        await site.agent.call('request_review', { changeset }),
        'pending_review',
      )
      const review = field(asked.output, 'changesetReview', 'id')
      const generation = field(await read(), 'changeset', 'generation')

      const refused = [
        await site.agent.call('approve_review', { id: review, seen: await seen() }),
        await site.agent.call('activate_changeset', { id: changeset, generation }),
        await site.agent.call('rollback_release', {
          id: 'rel_01JAB3XQ8ZK4M6N2P5R7S9T0VA',
          seen: field(await read(), 'base'),
        }),
      ]

      expect(refused.map(({ isError, output }) => [isError, output['code']])).toEqual([
        [true, 'insufficient_scope'],
        [true, 'insufficient_scope'],
        [true, 'insufficient_scope'],
      ])
      expect(field(await read(), 'approval')).toBeNull()
      expect(await site.published()).toBe(before)
    })
  })

  async function stricterBlog() {
    const structure = await site.agent.call('get_structure', {})
    const version = Number(structure.output['version'])
    const blog = field(structure.output, 'definition', 'collections', 'blog')
    if (!isRecord(blog) || !isRecord(blog['schema']))
      throw new Error(`no blog: ${JSON.stringify(structure.output).slice(0, 600)}`)
    const schema = blog['schema']
    const strict = {
      ...blog,
      schema: {
        ...schema,
        properties: {
          ...(isRecord(schema['properties']) ? schema['properties'] : {}),
          subtitle: { type: 'string', minLength: 1 },
        },
        required: [...(Array.isArray(schema['required']) ? schema['required'] : []), 'subtitle'],
      },
    }
    const setCollection = async (collection: unknown, at: number) => {
      const asked = await site.agent.call('set_collection', {
        version: at,
        name: 'blog',
        collection,
      })
      return asked.output['outcome'] === 'needs_confirmation'
        ? site.agent.call('set_collection', {
            version: at,
            name: 'blog',
            collection,
            confirm: true,
          })
        : asked
    }
    expectOutcome(await setCollection(strict, version), 'updated')
    return async () => {
      expectOutcome(await setCollection(blog, version + 1), 'updated')
    }
  }

  describe(`AC-2.0-3: a broken contract blocks the activation`, () => {
    it('answers blocked for an approved ChangeSet whose contracts fail now, and writes nothing', async () => {
      const generation = await approve()
      const restore = await stricterBlog()
      const before = await site.published()

      const blocked = await site.person.call('activate_changeset', { id: changeset, generation })
      const after = await site.published()
      await restore()
      const approval = field(await read(), 'approval', 'status')

      expect([blocked['outcome'], blocked['status']]).toEqual(['blocked', 200])
      expect(field(blocked, 'verdict', 'ok')).toBe(false)
      expect(field(await read(), 'changeset', 'status')).toBe('open')
      expect(after).toBe(before)
      expect(approval).toBe('valid')
    })
  })

  describe(`AC-2.0-12: a scheduled activation checks the contracts of its time, as one now does`, () => {
    it('fails as blocked when its time comes under a contract that fails then, and writes nothing', async () => {
      const generation = Number(field(await read(), 'changeset', 'generation'))
      const scheduled = await site.person.call('activate_changeset', {
        id: changeset,
        generation,
        publishAt: new Date(Date.now() + 1500).toISOString(),
      })
      const restore = await stricterBlog()
      const before = await site.published()

      await new Promise((resolve) => setTimeout(resolve, 1600))
      await cron(server)
      const runs = await eventually(
        () => scheduledRuns(server, changeset),
        (rows) => rows.length > 0,
      )
      const after = await site.published()
      await restore()

      expect(scheduled['outcome']).toBe('scheduled')
      expect(runs).toEqual([['failed', 'blocked']])
      expect(field(await read(), 'scheduled')).toBeNull()
      expect(field(await read(), 'changeset', 'status')).toBe('open')
      expect(after).toBe(before)
    })
  })

  describe(`AC-2.0-4: a concurrent change voids the approval`, () => {
    it('voids it when the ChangeSet changes after it, and the activation answers void', async () => {
      const generation = Number(field(await read(), 'changeset', 'generation'))
      await edit(
        changeset,
        'en',
        'one-deployment-many-sites',
        `${rewritten('en', 'one-deployment-many-sites')}\nOne more line.\n`,
      )
      const before = await site.published()

      const approval = field(await read(), 'approval')
      const stale = await site.person.call('activate_changeset', { id: changeset, generation })
      const current = await site.person.call('activate_changeset', {
        id: changeset,
        generation: field(await read(), 'changeset', 'generation'),
      })

      expect([field(approval, 'status'), field(approval, 'reason')]).toEqual(['void', 'changed'])
      expect([stale['outcome'], stale['reason']]).toEqual(['void', 'changed'])
      expect([current['outcome'], current['reason']]).toEqual(['void', 'changed'])
      expect(await site.published()).toBe(before)
    })

    it('voids it when the site publishes something else after it, and the activation answers void', async () => {
      const generation = await approve()
      await publishDirectly(site.agent, 'published-meanwhile', 'Published meanwhile')
      const before = await site.published()

      const approval = field(await read(), 'approval')
      const activated = await site.person.call('activate_changeset', { id: changeset, generation })

      expect([field(approval, 'status'), field(approval, 'reason')]).toEqual([
        'void',
        'production_moved',
      ])
      expect([activated['outcome'], activated['reason']]).toEqual(['void', 'production_moved'])
      expect(await site.published()).toBe(before)
    })
  })

  describe(`AC-2.0-13: an approval of what the person no longer sees answers conflict`, () => {
    it('refuses an approval once the ChangeSet or the site moved since the person read it, and approves nothing', async () => {
      const shown = await seen()
      await edit(
        changeset,
        'en',
        'one-deployment-many-sites',
        `${rewritten('en', 'one-deployment-many-sites')}\nA line the person never saw.\n`,
      )
      const again = await site.agent.call('request_review', { changeset })
      const current = field(again.output, 'changesetReview', 'id')
      const staleChangeset = await site.person.call('approve_review', { id: current, seen: shown })
      const before = await seen()
      await publishDirectly(site.agent, 'published-while-reading', 'Published while reading')
      const staleSite = await site.person.call('approve_review', { id: current, seen: before })

      expect([staleChangeset['outcome'], staleSite['outcome']]).toEqual(['conflict', 'conflict'])
      expect(field(await read(), 'review', 'id')).toBe(current)
    })
  })

  describe(`AC-2.0-5: a scheduled activation does not run once the site moved before its time`, () => {
    it('drops the activation when its time comes, and the site keeps what it published meanwhile', async () => {
      const generation = await approve()
      const publishAt = new Date(Date.now() + 1500).toISOString()
      const scheduled = await site.person.call('activate_changeset', {
        id: changeset,
        generation,
        publishAt,
      })
      await publishDirectly(site.agent, 'published-before-its-time', 'Published before its time')
      const before = await site.published()

      await new Promise((resolve) => setTimeout(resolve, 1600))
      await cron(server)
      const waiting = await eventually(
        async () => field(await read(), 'scheduled'),
        (value) => value === null,
      )
      const runs = await eventually(
        () => scheduledRuns(server, changeset),
        (rows) => rows.length > 1,
      )

      expect(scheduled['outcome']).toBe('scheduled')
      expect(waiting).toBeNull()
      expect(runs).toEqual([
        ['failed', 'blocked'],
        ['failed', 'production_moved'],
      ])
      expect(field(await read(), 'changeset', 'status')).toBe('open')
      expect(await site.published()).toBe(before)
    })
  })

  describe(`AC-2.0-6: the activation is atomic`, () => {
    it('puts all five entries and the redirect live in one release, when twenty activate at once', async () => {
      const generation = await approve()
      other = await openChangeset('Another change, approved before')
      await edit(other, 'en', 'from-draft-to-published', rewritten('en', 'from-draft-to-published'))
      await approve(other)
      beforeLive = await site.published({ bookkeeping: false })

      const answers = await Promise.all(
        Array.from({ length: 20 }, (_, index) =>
          site.person.call('activate_changeset', {
            id: changeset,
            generation,
            idempotencyKey: `acceptance-${index}`,
          }),
        ),
      )
      const hollware = await site.rpc()
      const listed = await site.agent.call('list_releases', {})
      const releases = Array.isArray(listed.output['releases']) ? listed.output['releases'] : []
      const edge = await hollware.getEntry(SITE_KEY, 'blog', 'edge-caching-basics', 'en', {
        formats: ['markdown'],
      })
      const born = await hollware.getEntry(SITE_KEY, 'blog', 'written-in-a-changeset', 'en')
      const moved = await hollware.resolvePath(SITE_KEY, '/ayuda/facturacion/pagos/reembolsos/')

      expect(answers.filter((answer) => answer['outcome'] === 'activated')).toHaveLength(1)
      expect(
        releases.map((release: unknown) => [field(release, 'kind'), field(release, 'changesetId')]),
      ).toEqual([
        ['changeset', changeset],
        ['genesis', null],
      ])
      expect(String(field(edge, 'entry', 'markdown'))).toContain(REWRITTEN)
      expect(field(born, 'outcome')).toBe('ok')
      expect([field(moved, 'outcome'), field(moved, 'path')]).toEqual([
        'redirect',
        '/ayuda/facturacion/pagos/devoluciones/',
      ])
      expect(field(await read(other), 'approval', 'reason')).toBe('production_moved')
    })
  })

  describe(`AC-2.0-10: what goes live is what the person approved`, () => {
    it('names in the release the generation and the hash of the approval', async () => {
      const approval = field(await read(), 'approval')
      const listed = await site.agent.call('list_releases', {})
      const live = Array.isArray(listed.output['releases']) ? listed.output['releases'][0] : null

      expect([field(live, 'changesetId'), field(live, 'generation'), field(live, 'hash')]).toEqual([
        changeset,
        field(approval, 'generation'),
        field(approval, 'hash'),
      ])
      expect(String(field(live, 'hash'))).toMatch(/^[0-9a-f]{64}$/)
    })
  })

  describe(`AC-2.0-7: the rollback leaves everything as it was`, () => {
    it('reads the site byte for byte as before the activation, publishes after it included, and lists both releases', async () => {
      await publishDirectly(
        site.agent,
        'published-after-it-went-live',
        'Published after it went live',
      )
      const listed = await site.agent.call('list_releases', {})
      const live = Array.isArray(listed.output['releases']) ? listed.output['releases'][0] : null
      const target = field(live, 'previousId')

      const back = await site.person.call('rollback_release', {
        id: target,
        seen: listed.output['base'],
      })
      const after = await site.published({ bookkeeping: false })
      const history = await site.agent.call('list_releases', {})

      expect(back['outcome']).toBe('rolled_back')
      expect(after).toBe(beforeLive)
      expect(field(await read(other), 'approval', 'reason')).toBe('production_moved')
      expect(
        (Array.isArray(history.output['releases']) ? history.output['releases'] : []).map(
          (release: unknown) => [field(release, 'kind'), field(release, 'current')],
        ),
      ).toEqual([
        ['rollback', true],
        ['changeset', false],
        ['genesis', false],
      ])
    })
  })

  describe(`AC-2.0-9: an agent without content:publish alters nothing the site publishes, whatever it writes`, () => {
    it('leaves every read of the site as it was through each operation that writes', async () => {
      const scopes = ['content:read', 'content:write', 'review:read', 'review:comment'] as const
      const author = agentWith(server, await seedToken(server, { scopes }))
      const before = await site.published({ bookkeeping: false })
      const called = new Set<string>()
      const call = async (operation: string, input: Record<string, unknown>) => {
        called.add(operation)
        const answer = await author.call(operation, input)
        return [answer.output['outcome'] ?? answer.output['code'], answer.output] as const
      }
      const live = await entryNamed(author, 'blog', 'en', 'markdown-as-source-of-truth')
      const read = await author.call('get_entry', {
        collection: 'blog',
        locale: 'en',
        slug: 'markdown-as-source-of-truth',
      })
      const publishedRevision = field(read.output, 'entry', 'lastPublication', 'revision')
      const root = await entryNamed(author, 'help', 'es', 'facturacion')
      const translation = await entryNamed(author, 'blog', 'en', 'edge-caching-basics')

      const [, opened] = await call('create_changeset', { title: 'An author’s ChangeSet' })
      const own = String(field(opened, 'changeset', 'id'))
      const outcomes = [
        (
          await call('create_draft', {
            collection: 'blog',
            locale: 'en',
            slug: 'an-authors-draft',
            markdown: post('An author’s draft', 'an-authors-draft'),
          })
        )[0],
        (
          await call('update_draft', {
            ...live,
            markdown: rewritten('en', 'markdown-as-source-of-truth'),
          })
        )[0],
        (
          await call('update_draft', {
            ...translation,
            markdown: rewritten('en', 'edge-caching-basics'),
            translatedFrom: { locale: 'es' },
          })
        )[0],
      ]
      const units = async () => {
        const answer = await author.call('get_entry', {
          collection: 'blog',
          locale: 'en',
          slug: 'markdown-as-source-of-truth',
        })
        const sections = field(answer.output, 'entry', 'sections')
        return {
          title: field(answer.output, 'entry', 'fieldHashes', 'title'),
          sections: (Array.isArray(sections) ? sections : []).map((section: unknown) => ({
            id: field(section, 'id'),
            heading: field(section, 'heading'),
            hash: field(section, 'hash'),
          })),
        }
      }
      const added = async () =>
        (await units()).sections.find((section) => section.heading === 'Added by an author')
      const first = await units()
      outcomes.push(
        (
          await call('update_fields', {
            id: live.id,
            fields: { title: { hash: first.title, value: 'Markdown, kept by an author' } },
          })
        )[0],
        (
          await call('insert_section', {
            id: live.id,
            after: first.sections.at(-1)?.id,
            markdown: '## Added by an author\n\nWords of an author.\n',
          })
        )[0],
      )
      const inserted = await added()
      outcomes.push(
        (
          await call('move_section', {
            id: live.id,
            section: inserted?.id,
            hash: inserted?.hash,
            after: null,
          })
        )[0],
      )
      const moved = await added()
      outcomes.push(
        (
          await call('update_section', {
            id: live.id,
            section: moved?.id,
            hash: moved?.hash,
            markdown: '## Added by an author\n\nOther words of an author.\n',
          })
        )[0],
      )
      const changed = await added()
      outcomes.push(
        (
          await call('delete_section', { id: live.id, section: changed?.id, hash: changed?.hash })
        )[0],
      )
      const edited = await entryNamed(author, 'blog', 'en', 'markdown-as-source-of-truth')
      const [published, asked] = await call('publish', edited)
      const review = String(field(asked, 'review', 'id'))
      outcomes.push(
        published,
        (await call('comment_review', { id: review, body: 'Looks right.' }))[0],
        (await call('request_review', { changeset: own }))[0],
        (await call('restore_revision', { ...edited, revision: publishedRevision }))[0],
        (
          await call('move_entry', {
            ...(await entryNamed(author, 'blog', 'en', 'markdown-as-source-of-truth')),
            slug: 'moved-by-an-author',
          })
        )[0],
        (await call('move_entry', { ...root, index: 0 }))[0],
        (
          await call(
            'delete_entry',
            await entryNamed(author, 'blog', 'en', 'markdown-as-source-of-truth'),
          )
        )[0],
        (await call('restore_entry', { id: live.id }))[0],
        (await call('preview_entry', { id: live.id }))[0],
        (await call('preview_changeset', { id: own }))[0],
        (
          await call('port_change', { revision: publishedRevision, to: ['1.x'], changeset: own })
        )[0],
      )
      const [uploaded, asset] = await call('upload_asset', {
        filename: 'notes.pdf',
        alt: 'Notes',
        data: btoa('%PDF-1.7\n% an author\n%%EOF\n'),
      })
      outcomes.push(
        uploaded,
        (await call('update_asset', { id: field(asset, 'asset', 'id'), alt: 'Other notes' }))[0],
      )
      const [requested, ready] = await call('request_upload', {
        idempotencyKey: 'an-author-requests',
        filename: 'later.pdf',
        alt: 'Later',
        bytes: 64,
      })
      outcomes.push(
        requested,
        (
          await call('complete_upload', {
            idempotencyKey: 'an-author-completes',
            id: field(ready, 'upload', 'id'),
          })
        )[0],
        (await call('rebase_changeset', { id: own }))[0],
        (
          await call('resolve_item', {
            id: own,
            item: live.id,
            generation: field(opened, 'changeset', 'generation'),
          })
        )[0],
        (
          await call('set_menu', {
            changeset: own,
            name: 'author',
            revision: 0,
            items: [{ depth: 0, label: { en: 'Docs', es: 'Docs' }, link: { path: '/docs/' } }],
          })
        )[0],
        (await call('delete_menu', { changeset: own, name: 'author', revision: 1 }))[0],
        (
          await call('set_recipe', {
            changeset: own,
            name: 'author',
            revision: 0,
            nodes: [{ depth: 0, kind: 'stack' }],
          })
        )[0],
        (
          await call('set_layout', {
            changeset: own,
            collection: 'blog',
            revision: 0,
            default: 'author',
            field: null,
          })
        )[0],
        (await call('delete_recipe', { changeset: own, name: 'author', revision: 1 }))[0],
        (
          await call('set_block_type', {
            changeset: own,
            name: 'author-note',
            revision: 0,
            props: { type: 'object', additionalProperties: false },
            allowedIn: { collections: ['blog'], topLevel: true },
          })
        )[0],
        (
          await call('migrate_blocks', {
            changeset: own,
            name: 'author-note',
            migration: { drop: ['old'] },
            entries: [{ id: live.id, revision: String(publishedRevision) }],
          })
        )[0],
        (await call('delete_block_type', { changeset: own, name: 'author-note', revision: 1 }))[0],
        (
          await call('revoke_grant', {
            id: 'agt_01JZ0000000000000000000000',
            idempotencyKey: 'an-author-revokes',
          })
        )[0],
        (
          await call('cancel_operation', {
            id: String(field(opened, 'receipt', 'id')),
            idempotencyKey: 'an-author-cancels',
          })
        )[0],
        (
          await call('record_evidence', {
            idempotencyKey: 'an-author-checks',
            changeset: own,
            snapshot: `v1.0.${'0'.repeat(64)}.0.0.${'0'.repeat(64)}`,
            check: 'links',
            verdict: 'pass',
            coverage: [{ entry: live.id, revision: null }],
          })
        )[0],
        (await call('abandon_changeset', { id: own }))[0],
      )
      const granted: readonly string[] = withImplied(scopes)
      const writes = OPERATIONS.filter(
        (operation) =>
          operation.effect !== 'read' && operation.scopes.every((scope) => granted.includes(scope)),
      ).map((operation) => operation.name)

      expect([...called].toSorted()).toEqual(writes.toSorted())
      expect(outcomes).toEqual([
        'saved',
        'saved',
        'saved',
        'saved',
        'saved',
        'saved',
        'saved',
        'saved',
        'pending_review',
        'commented',
        'invalid_input',
        'saved',
        'insufficient_scope',
        'insufficient_scope',
        'published',
        'not_trashed',
        'ok',
        'ok',
        'invalid_input',
        'created',
        'insufficient_scope',
        'ready',
        'refused',
        'unchanged',
        'not_found',
        'recorded',
        'recorded',
        'recorded',
        'recorded',
        'blocked',
        'recorded',
        'conflicts',
        'recorded',
        'not_found',
        'not_cancellable',
        'stale',
        'abandoned',
      ])
      expect(await site.published({ bookkeeping: false })).toBe(before)
    })
  })

  describe(`AC-2.0-18: a campaign larger than one answer is read and reviewed whole over MCP`, () => {
    it('reads every entry a page at a time, and each one whole, under the cap of an answer', async () => {
      const opened = await site.agent.call('create_changeset', { title: 'A long campaign' })
      const campaign = String(field(opened.output, 'changeset', 'id'))
      const words = 'A line of the long campaign, written again and again. '.repeat(900)
      const slugs = Array.from({ length: 12 }, (_, index) => `long-campaign-${index}`)
      for (const slug of slugs) {
        expectOutcome(
          await site.agent.call('create_draft', {
            collection: 'blog',
            locale: 'en',
            slug,
            markdown: post(`Long campaign ${slug}`, slug, words),
            changeset: campaign,
          }),
          'saved',
        )
      }
      const listed: string[] = []
      let cursor: unknown = null
      do {
        const page = await site.agent.call('get_changeset', {
          id: campaign,
          limit: 5,
          ...(typeof cursor === 'string' ? { cursor } : {}),
        })
        expectOutcome(page, 'ok')
        const items = page.output['items']
        for (const item of Array.isArray(items) ? items : []) {
          listed.push(String(field(item, 'entry', 'id')))
        }
        cursor = page.output['nextCursor']
      } while (typeof cursor === 'string')
      const whole = []
      for (const id of listed) {
        const one = await site.agent.call('get_changeset', { id: campaign, item: id })
        const items = one.output['items']
        whole.push(Array.isArray(items) ? String(field(items[0], 'entry', 'slug')) : '')
        expect(
          String(field(Array.isArray(items) ? items[0] : null, 'proposed')).length,
        ).toBeGreaterThan(48_000)
      }
      expectOutcome(await site.agent.call('abandon_changeset', { id: campaign }), 'abandoned')

      expect(whole.toSorted()).toEqual(slugs.toSorted())
    })
  })

  describe(`AC-2.0-19: a ChangeSet behind the site is rebased over MCP and goes live with both changes`, () => {
    it('voids the approval when the site publishes the entry, and activates what the rebase merged once approved again', async () => {
      const slug = 'rebased-over-the-site'
      await publishDirectly(site.agent, slug, 'Rebased over the site')
      const campaign = await openChangeset('Describe the post again')
      await edit(
        campaign,
        'en',
        slug,
        post('Rebased over the site', slug).replace(
          'A post that the acceptance suite writes, short and plain.',
          'Described again in a ChangeSet.',
        ),
      )
      const approved = await approve(campaign)
      const published = await entryNamed(site.agent, 'blog', 'en', slug)
      const saved = await site.agent.call('update_draft', {
        ...published,
        markdown: post('Rebased over the site', slug, 'Words the site published meanwhile.'),
      })
      const version = field(saved.output, 'entry', 'version')
      const warned = await site.agent.call('publish', { id: published.id, version })
      expectOutcome(
        await site.agent.call('publish', {
          id: published.id,
          version,
          acknowledgeWarnings: field(warned.output, 'verdict', 'warnings'),
        }),
        'published',
      )
      const behind = await site.person.call('activate_changeset', {
        id: campaign,
        generation: approved,
      })
      const stale = await read(campaign)
      const rebased = await site.agent.call('rebase_changeset', { id: campaign })
      const generation = await approve(campaign)
      const activated = await site.person.call('activate_changeset', { id: campaign, generation })
      const live = await (
        await site.rpc()
      ).getEntry(SITE_KEY, 'blog', slug, 'en', { formats: ['markdown'] })
      const markdown = String(field(live, 'entry', 'markdown'))

      expect([behind['outcome'], behind['reason']]).toEqual(['void', 'production_moved'])
      expect(
        Array.isArray(stale['items']) ? stale['items'].map((item) => field(item, 'stale')) : [],
      ).toEqual([true])
      expect([rebased.output['outcome'], rebased.output['rebased']]).toEqual([
        'rebased',
        [published.id],
      ])
      expect(generation).toBeGreaterThan(approved)
      expect(activated['outcome']).toBe('activated')
      expect([
        markdown.includes('Described again in a ChangeSet.'),
        markdown.includes('Words the site published meanwhile.'),
      ]).toEqual([true, true])
    })
  })

  describe(`AC-2.0-22: a ChangeSet that moves an entry the site moved elsewhere since is settled by its place over MCP and goes live there`, () => {
    it('names the place both moved, keeps the ChangeSet’s once told, and puts the entry there when approved again', async () => {
      const slug = 'placed-twice'
      const at = (where: string) => ({ slug: where, parent: null, position: null })
      await publishDirectly(site.agent, slug, 'Placed twice')
      const campaign = await openChangeset('Move the post')
      const inIt = await entryNamed(site.agent, 'blog', 'en', slug, campaign)
      expectOutcome(
        await site.agent.call('move_entry', {
          ...inIt,
          slug: 'placed-by-the-changeset',
          changeset: campaign,
        }),
        'moved',
      )
      const approved = await approve(campaign)
      const live = await entryNamed(site.agent, 'blog', 'en', slug)
      expectOutcome(
        await site.agent.call('move_entry', { ...live, slug: 'placed-by-the-site' }),
        'moved',
      )
      const behind = await site.person.call('activate_changeset', {
        id: campaign,
        generation: approved,
      })
      const stale = await read(campaign)
      const rebased = await site.agent.call('rebase_changeset', { id: campaign })
      const resolved = await site.agent.call('resolve_item', {
        id: campaign,
        item: inIt.id,
        generation: field(await read(campaign), 'changeset', 'generation'),
        resolutions: [{ kind: 'place', take: 'ours' }],
      })
      const generation = await approve(campaign)
      const activated = await site.person.call('activate_changeset', { id: campaign, generation })
      const rpc = await site.rpc()
      const there = await rpc.getEntry(SITE_KEY, 'blog', 'placed-by-the-changeset', 'en')

      expect([behind['outcome'], behind['reason']]).toEqual(['void', 'production_moved'])
      expect(
        Array.isArray(stale['items']) ? stale['items'].map((item) => field(item, 'stale')) : [],
      ).toEqual([true])
      expect([rebased.output['outcome'], rebased.output['conflicts']]).toEqual([
        'conflicts',
        [
          {
            entry: inIt.id,
            conflicts: [
              {
                kind: 'place',
                base: at(slug),
                ours: at('placed-by-the-changeset'),
                theirs: at('placed-by-the-site'),
              },
            ],
          },
        ],
      ])
      expect(resolved.output['outcome']).toBe('resolved')
      expect(generation).toBeGreaterThan(approved)
      expect(activated['outcome']).toBe('activated')
      expect(field(there, 'entry', 'id')).toBe(inIt.id)
    })
  })
}
