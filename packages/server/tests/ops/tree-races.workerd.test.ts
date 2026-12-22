import { env } from 'cloudflare:workers'
import { compiledAtVersion } from '../../src/structure/compiling.ts'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { allHandlers } from '../../src/ops/index.ts'
import { resolvePath } from '../../src/ops/resolve.ts'
import type { ContentStore } from '../../src/ports.ts'
import { runDueUnpublishes } from '../../src/schedule/run.ts'
import { newHelp, rowsOf } from './help.ts'
import { agent, warmUpComark } from './support.ts'
import { routed } from '../support/store.ts'

const handlers = allHandlers()

vi.setConfig({ testTimeout: 120_000 })
beforeAll(warmUpComark, 120_000)

type Help = Awaited<ReturnType<typeof newHelp>>

function before<
  Method extends 'publish' | 'moveEntry' | 'publishGroup' | 'approveReview' | 'unpublish',
>(
  method: Method,
  intervene: () => Promise<unknown>,
  times = 1,
): (store: ContentStore) => ContentStore {
  let left = times
  return (store) => ({
    ...store,
    [method]: async (...args: Parameters<ContentStore[Method]>) => {
      if (left > 0) {
        left -= 1
        await intervene()
      }
      return Reflect.apply(store[method], store, args)
    },
  })
}

function siblingsOf(rows: Awaited<ReturnType<typeof rowsOf>>, parent: string | null) {
  return rows
    .filter((row) => row.parent === parent)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((row) => [row.slug, row.position])
}

describe('the tree under writes at the same time', () => {
  it('does not publish a child whose parent was unpublished after the child was checked', async () => {
    let world: Help | undefined
    world = await newHelp(
      'race-publish',
      before('publish', async () => {
        const parent = await world?.current('padre')
        if (parent !== undefined) await world?.writer.unpublish({ id: parent.id })
      }),
    )
    await world.page('padre')
    await world.page('hija', 'padre')
    const padre = await world.current('padre')
    await agent(world.context({}, world.plain)).publish({ id: padre.id, version: padre.version })
    const hija = await world.current('hija')

    const answer = await world.writer.publish({ id: hija.id, version: hija.version })

    expect(answer.outcome).toBe('blocked')
    expect(answer.verdict?.errors.map((error) => error.params?.['reason'])).toEqual(['unpublished'])
    expect((await world.current('hija')).status).toBe('draft')
  })

  it('keeps sibling positions distinct when two entries move into the same parent at once', async () => {
    let world: Help | undefined
    world = await newHelp(
      'race-positions',
      before('moveEntry', async () => {
        const other = await world?.current('b')
        if (other !== undefined) {
          await agent(world?.context({}, world.plain) ?? never()).moveEntry({
            id: other.id,
            version: other.version,
            parent: 'q',
            index: 0,
          })
        }
      }),
    )
    await world.page('p')
    await world.page('q')
    await world.page('a', 'p')
    await world.page('b', 'p')
    await world.page('c', 'q')
    const a = await world.current('a')

    const moved = await world.writer.moveEntry({
      id: a.id,
      version: a.version,
      parent: 'q',
      index: 0,
    })

    expect(moved.outcome).toBe('moved')
    expect(siblingsOf(await rowsOf(world.tenant.key), 'q')).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 2],
    ])
    expect(siblingsOf(await rowsOf(world.tenant.key), 'p')).toEqual([])
  })

  it('refuses a move that a child created meanwhile would make deeper than the collection allows', async () => {
    let world: Help | undefined
    world = await newHelp(
      'race-depth',
      before('moveEntry', () =>
        agent(world?.context({}, world.plain) ?? never()).createDraft({
          collection: 'help',
          locale: 'es',
          slug: 'c',
          parent: 'b',
          markdown: '---\ntitle: C\n---\n\nC\n',
        }),
      ),
    )
    await world.page('x')
    await world.page('a')
    await world.page('b', 'a')
    const a = await world.current('a')

    const moved = await world.writer.moveEntry({ id: a.id, version: a.version, parent: 'x' })

    expect([moved.outcome, moved.reason]).toEqual(['invalid_parent', 'too_deep'])
    expect((await rowsOf(world.tenant.key)).map((row) => row.slug_path)).toEqual([
      'a',
      'a/b',
      'a/b/c',
      'x',
    ])
  })

  it('sends the event of a descendant published while its ancestor moved, at its new path', async () => {
    let world: Help | undefined
    world = await newHelp(
      'race-events',
      before('moveEntry', async () => {
        const hija = await world?.current('hija')
        if (hija !== undefined) {
          await agent(world?.context({}, world.plain) ?? never()).publish({
            id: hija.id,
            version: hija.version,
          })
        }
      }),
    )
    await world.page('padre')
    await world.page('hija', 'padre')
    await world.publishAll('padre')
    const padre = await world.current('padre')

    await world.writer.moveEntry({ id: padre.id, version: padre.version, slug: 'madre' })

    const { results } = await routed(env.DB, world.tenant.key)
      .prepare(
        "SELECT json_extract(payload, '$.path') AS path FROM outbox WHERE site_id = ?1 AND kind = 'entry.published' ORDER BY path",
      )
      .bind(world.tenant.key)
      .all<{ path: string }>()
    expect(results.map((row) => row.path)).toContain('/ayuda/madre/hija/')
  })

  it.for(['one', 'group'] as const)(
    'sends the event of %s at the path it has, when its parent is renamed while it is published',
    async (how) => {
      let world: Help | undefined
      world = await newHelp(
        `race-place-${how}`,
        before(how === 'one' ? 'publish' : 'publishGroup', async () => {
          const padre = await world?.current('padre')
          if (padre !== undefined) {
            await agent(world?.context({}, world.plain) ?? never()).moveEntry({
              id: padre.id,
              version: padre.version,
              slug: 'madre',
            })
          }
        }),
      )
      await world.page('padre')
      await world.page('hija', 'padre')
      await world.page('suelta')
      const padre = await world.current('padre')
      await agent(world.context({}, world.plain)).publish({ id: padre.id, version: padre.version })
      const [hija, suelta] = [await world.current('hija'), await world.current('suelta')]

      const answer = await world.writer.publish({
        id: hija.id,
        version: hija.version,
        ...(how === 'one' ? {} : { group: [{ id: suelta.id, version: suelta.version }] }),
      })

      const { results } = await routed(env.DB, world.tenant.key)
        .prepare(
          "SELECT json_extract(payload, '$.path') AS path FROM outbox WHERE kind = 'entry.published' AND entry_id = ?1",
        )
        .bind(hija.id)
        .all<{ path: string }>()
      expect([answer.outcome, answer.entry?.slugPath]).toEqual(['published', 'madre/hija'])
      expect(results.map((row) => row.path)).toEqual(['/ayuda/madre/hija/'])
    },
  )

  it.for([
    ['one', 'unpublished'],
    ['group', 'unpublished'],
    ['one', 'moved'],
  ] as const)(
    'publishes %s with no link to an entry %s while it is published',
    async ([how, change]) => {
      let world: Help | undefined
      world = await newHelp(
        `race-${how}-${change}`,
        before(how === 'one' ? 'publish' : 'publishGroup', async () => {
          const target = await world?.current('target')
          if (target === undefined) return
          const other = agent(world?.context({}, world.plain) ?? never())
          await (change === 'moved'
            ? other.moveEntry({ id: target.id, version: target.version, slug: 'elsewhere' })
            : other.unpublish({ id: target.id }))
        }),
      )
      await world.page('target')
      const target = await world.current('target')
      await agent(world.context({}, world.plain)).publish({
        id: target.id,
        version: target.version,
      })
      const suelta = await world.page('suelta')
      const linking = await world.page('linking')
      await world.writer.updateDraft({
        id: linking.id,
        version: linking.version,
        markdown: '---\ntitle: Linking\n---\n\nRead [this](/ayuda/target/).\n',
      })
      const { version } = await world.current('linking')

      const answer = await world.writer.publish({
        id: linking.id,
        version,
        ...(how === 'one' ? {} : { group: [{ id: suelta.id, version: suelta.version }] }),
      })

      expect([answer.outcome, answer.verdict?.errors.map((error) => error.code)]).toEqual([
        'blocked',
        [
          change === 'moved'
            ? 'internal-links-resolve.missing'
            : 'internal-links-resolve.unpublished',
        ],
      ])
      expect((await world.current('linking')).status).toBe('draft')
    },
  )

  it('approves no review whose entry links to another of it renamed while the review is checked', async () => {
    let world: Help | undefined
    let armed = false
    world = await newHelp('race-approval-target', (store) => ({
      ...store,
      findEntryById: async (...args: Parameters<ContentStore['findEntryById']>) => {
        const target = armed ? await world?.current('target') : undefined
        if (target !== undefined && args[1] === target.id) {
          armed = false
          await agent(world?.context({}, world.plain) ?? never()).moveEntry({
            id: target.id,
            version: target.version,
            slug: 'elsewhere',
          })
        }
        return store.findEntryById(...args)
      },
    }))
    const linking = await world.page('linking')
    const target = await world.page('target')
    await world.writer.updateDraft({
      id: linking.id,
      version: linking.version,
      markdown: '---\ntitle: Linking\n---\n\nRead [this](/ayuda/target/).\n',
    })
    const { version } = await world.current('linking')
    const asked = await agent(
      world.context({
        principal: {
          kind: 'token',
          userId: world.tenant.userId,
          tokenId: world.tenant.tokenId,
          site: world.tenant.key,
          scopes: ['content:read', 'content:write'],
        },
      }),
    ).publish({
      id: linking.id,
      version,
      group: [{ id: target.id, version: target.version }],
    })
    armed = true

    const approved = await world.approver.approveReview({ id: asked.review?.id ?? '' })

    expect([approved.outcome, approved.verdict?.errors.map((error) => error.code)]).toEqual([
      'blocked',
      ['internal-links-resolve.missing'],
    ])
    expect((await world.current('linking')).status).toBe('draft')
  })

  it('keeps an entry live when another that links to it is published while it is unpublished', async () => {
    let world: Help | undefined
    world = await newHelp(
      'race-referrer',
      before('unpublish', async () => {
        const linking = await world?.current('linking')
        if (linking !== undefined) {
          await agent(world?.context({}, world.plain) ?? never()).publish({
            id: linking.id,
            version: linking.version,
          })
        }
      }),
    )
    const target = await world.page('target')
    await world.publishAll('target')
    const linking = await world.page('linking')
    await world.writer.updateDraft({
      id: linking.id,
      version: linking.version,
      markdown: '---\ntitle: Linking\n---\n\nRead [this](/ayuda/target/).\n',
    })

    const answer = await world.writer.unpublish({ id: target.id })

    expect([answer.outcome, answer.referrers?.map(({ entry }) => entry.slug)]).toEqual([
      'blocked',
      ['linking'],
    ])
    expect((await world.current('target')).status).toBe('published')
  })

  it('writes nothing and says so when the site never stops changing while a review is approved', async () => {
    let world: Help | undefined
    world = await newHelp(
      'race-approval-always',
      before(
        'approveReview',
        async () => {
          const b = await world?.current('b')
          const a = await world?.current('a')
          if (a === undefined || b === undefined) return
          await agent(world?.context({}, world.plain) ?? never()).moveEntry({
            id: b.id,
            version: b.version,
            index: (b.position ?? 0) < (a.position ?? 0) ? 1 : 0,
          })
        },
        3,
      ),
    )
    const a = await world.page('a')
    await world.page('b')
    const asked = await world.writer.requestReview({ id: a.id, version: a.version })

    await expect(world.approver.approveReview({ id: asked.review?.id ?? '' })).rejects.toThrow(
      'Other entries of the site changed while the approval of',
    )
    expect((await world.current('a')).status).toBe('draft')
  })

  it('answers the place an entry has when its siblings are reordered while its review is approved', async () => {
    let world: Help | undefined
    world = await newHelp(
      'race-approval',
      before('approveReview', async () => {
        const b = await world?.current('b')
        if (b !== undefined) {
          await agent(world?.context({}, world.plain) ?? never()).moveEntry({
            id: b.id,
            version: b.version,
            index: 0,
          })
        }
      }),
    )
    const a = await world.page('a')
    await world.page('b')
    const asked = await agent(
      world.context({
        principal: {
          kind: 'token',
          userId: world.tenant.userId,
          tokenId: world.tenant.tokenId,
          site: world.tenant.key,
          scopes: ['content:read', 'content:write'],
        },
      }),
    ).publish({ id: a.id, version: a.version })

    const approved = await world.approver.approveReview({ id: asked.review?.id ?? '' })

    expect([approved.outcome, approved.entry?.position]).toEqual(['published', 1])
  })

  it('reads the depth of the definition of the site as it is now, not as the Worker compiled it', async () => {
    const world = await newHelp('race-definition')
    await world.page('a')
    await world.page('b', 'a')
    await routed(env.DB, world.tenant.key)
      .prepare('UPDATE sites SET definition = ?1 WHERE id = ?2')
      .bind(
        JSON.stringify({ collections: { help: { nesting: { maxDepth: 2 } } } }),
        world.tenant.key,
      )
      .run()

    const answer = await world.writer.createDraft({
      collection: 'help',
      locale: 'es',
      slug: 'c',
      parent: 'b',
      markdown: '---\ntitle: C\n---\n\nC\n',
    })

    expect(answer.verdict?.errors.map((error) => error.params?.['reason'])).toEqual(['changed'])
    expect((await rowsOf(world.tenant.key)).map((row) => row.slug)).toEqual(['a', 'b'])
  })
})

describe('the store of a nested collection', () => {
  it('writes no move whose path is not the path of its parent and its slug', async () => {
    const world = await newHelp('store-path')
    await world.page('p')
    const a = await world.page('a')
    const p = await world.current('p')

    const written = await world.plain.moveEntry(world.tenant.key, {
      entryId: a.id,
      expectedVersion: a.version,
      slug: 'a',
      slugPath: 'elsewhere/a',
      parent: { id: p.id, slugPath: 'p' },
      position: 0,
      positions: [],
      subtree: null,
      events: [],
      redirects: [],
      descendants: '',
      livePaths: ['elsewhere/a'],
      tree: { collection: 'help', locale: 'es', maxDepth: 3 },
    })

    const root = await world.plain.moveEntry(world.tenant.key, {
      entryId: a.id,
      expectedVersion: a.version,
      slug: 'a',
      slugPath: 'p/a',
      parent: null,
      position: a.position,
      positions: [],
      subtree: null,
      events: [],
      redirects: [],
      descendants: '',
      livePaths: ['p/a'],
      tree: { collection: 'help', locale: 'es', maxDepth: 3 },
    })

    expect([written.outcome, root.outcome]).toEqual(['tree_changed', 'tree_changed'])
    expect((await rowsOf(world.tenant.key)).map((row) => row.slug_path)).toEqual(['a', 'p'])
  })
})

describe('reviews, schedules and the trash of a nested collection', () => {
  it('refuses a review that unpublishes a parent without its published children, and approves both', async () => {
    const world = await newHelp('review-children')
    await world.page('padre')
    await world.page('hija', 'padre')
    await world.publishAll('padre', 'hija')
    await world.page('otra')
    const ask = async (withChild: boolean) => {
      const [padre, hija, otra] = await Promise.all(
        ['padre', 'hija', 'otra'].map((slug) => world.current(slug)),
      )
      if (padre === undefined || hija === undefined || otra === undefined) throw new Error('gone')
      return world.writer.requestReview({
        id: otra.id,
        version: otra.version,
        unpublish: [
          { id: padre.id, version: padre.version },
          ...(withChild ? [{ id: hija.id, version: hija.version }] : []),
        ],
      })
    }

    const alone = await ask(false)
    const both = await ask(true)
    const approved =
      both.review === undefined ? both : await world.writer.approveReview({ id: both.review.id })

    expect([alone.outcome, alone.verdict?.errors.map((error) => error.message)]).toEqual([
      'blocked',
      ['Its published children "hija" would be left with no page above them.'],
    ])
    expect(approved.outcome).toBe('published')
    expect([(await world.current('padre')).status, (await world.current('hija')).status]).toEqual([
      'draft',
      'draft',
    ])
  })

  it('blocks the approval of a review whose parent got a published child after it was asked', async () => {
    const world = await newHelp('review-later-child')
    await world.page('padre')
    await world.publishAll('padre')
    await world.page('hija', 'padre')
    await world.page('otra')
    const [padre, otra] = [await world.current('padre'), await world.current('otra')]
    const asked = await world.writer.requestReview({
      id: otra.id,
      version: otra.version,
      unpublish: [{ id: padre.id, version: padre.version }],
    })
    await world.publishAll('hija')

    const approved = await world.writer.approveReview({ id: asked.review?.id ?? '' })

    expect(approved.outcome).toBe('blocked')
    expect([(await world.current('padre')).status, (await world.current('hija')).status]).toEqual([
      'published',
      'published',
    ])
  })

  it('answers has_children for an unpublication due now, and the cron tells it failed and keeps the parent', async () => {
    const world = await newHelp('schedule-children')
    await world.page('padre')
    await world.page('hija', 'padre')
    await world.publishAll('padre', 'hija')
    const padre = await world.current('padre')

    const now = await world.writer.scheduleUnpublish({
      id: padre.id,
      unpublishAt: '2020-01-01T00:00:00.000Z',
    })
    await world.writer.scheduleUnpublish({ id: padre.id, unpublishAt: '2026-10-13T10:30:00.000Z' })
    world.time.set('2026-10-13T11:00:00.000Z')
    const lines: object[] = []
    const due = (held: readonly boolean[]) => {
      const left = [...held]
      return runDueUnpublishes({
        key: world.tenant.site.key,
        site: async () => ((left.shift() ?? true) ? world.tenant.site : null),
        store: world.plain,
        handlers,
        clock: world.time.clock,
        log: (line) => lines.push(line),
        scopesOf: () => Promise.resolve(['content:read', 'content:write', 'content:publish']),
      })
    }
    const atVersion = async (version: number) =>
      routed(env.DB, world.tenant.key)
        .prepare('UPDATE sites SET version = ?1 WHERE id = ?2')
        .bind(version, world.tenant.key)
        .run()
    const waited = [await due([false])]
    compiledAtVersion(world.tenant.site, 1)
    await atVersion(2)
    waited.push(await due([]))
    await atVersion(1)
    lines.length = 0
    const run = await due([])

    expect([now.outcome, now.children?.map((child) => child.slug)]).toEqual([
      'has_children',
      ['hija'],
    ])
    expect(waited).toEqual([
      { published: 0, cancelled: 0 },
      { published: 0, cancelled: 0 },
    ])
    expect(run).toEqual({ published: 0, cancelled: 1 })
    expect(lines).toEqual([expect.objectContaining({ outcome: 'has_children' })])
    expect((await world.current('padre')).status).toBe('published')
  })

  it('puts an entry back from the trash after its siblings, which moved meanwhile', async () => {
    const world = await newHelp('restore-position')
    await world.page('p')
    await world.page('a', 'p')
    await world.page('b', 'p')
    await world.page('c', 'p')
    const b = await world.current('b')
    await world.writer.deleteEntry({ id: b.id, version: b.version })
    const c = await world.current('c')
    await world.writer.moveEntry({ id: c.id, version: c.version, index: 0 })

    await world.writer.restoreEntry({ id: b.id })

    expect(siblingsOf(await rowsOf(world.tenant.key), 'p')).toEqual([
      ['c', 0],
      ['a', 1],
      ['b', 2],
    ])
  })

  it('keeps in the trash an entry deeper than the depth the definition of the site has now', async () => {
    const world = await newHelp('restore-depth')
    await world.page('a')
    await world.page('b', 'a')
    const b = await world.current('b')
    await world.writer.deleteEntry({ id: b.id, version: b.version })
    await routed(env.DB, world.tenant.key)
      .prepare('UPDATE sites SET definition = ?1 WHERE id = ?2')
      .bind(
        JSON.stringify({ collections: { help: { nesting: { maxDepth: 1 } } } }),
        world.tenant.key,
      )
      .run()

    const answer = await world.writer.restoreEntry({ id: b.id })

    expect(answer.outcome).not.toBe('restored')
    expect(
      await routed(env.DB, world.tenant.key)
        .prepare('SELECT deleted_at IS NOT NULL AS trashed FROM entries WHERE id = ?1')
        .bind(b.id)
        .first(),
    ).toEqual({ trashed: 1 })
  })

  it('renumbers a parent of fifty children in statements under the limit of D1', async () => {
    const world = await newHelp('many-siblings')
    await world.page('p')
    for (let n = 0; n < 50; n += 1) await world.page(`n${n}`, 'p')
    const last = await world.current('n49')

    const moved = await world.writer.moveEntry({ id: last.id, version: last.version, index: 0 })

    const order = siblingsOf(await rowsOf(world.tenant.key), 'p')
    expect(moved.outcome).toBe('moved')
    expect(order.slice(0, 3)).toEqual([
      ['n49', 0],
      ['n0', 1],
      ['n1', 2],
    ])
    expect(new Set(order.map(([, position]) => position)).size).toBe(50)
  })
})

describe('resolving paths of a nested collection', () => {
  it('answers an old path of an entry before an entry that has its last slug now', async () => {
    const world = await newHelp('resolve-exact')
    await world.page('a')
    await world.page('x', 'a')
    await world.page('b')
    await world.publishAll('a', 'x', 'b')
    const x = await world.current('x')
    await world.writer.moveEntry({ id: x.id, version: x.version, slug: 'z' })
    await world.page('x', 'b')
    await world.publishAll('x')

    const answer = await resolvePath({ path: '/ayuda/a/x/' }, world.reader)

    expect(answer).toMatchObject({ outcome: 'redirect', slug: 'z', path: '/ayuda/a/z/' })
  })

  it('resolves no draft, even read in the head view', async () => {
    const world = await newHelp('resolve-draft')
    await world.page('publicada')
    await world.publishAll('publicada')
    await world.page('secreta')
    const head = world.context({
      view: 'head',
      principal: { kind: 'binding', scopes: ['content:read'] },
    })

    const resolve = (path: string) => resolvePath({ path }, head)

    expect((await resolve('/ayuda/publicada/')).outcome).toBe('ok')
    expect(await resolve('/ayuda/secreta/')).toEqual({ outcome: 'not_found' })
  })
})

function never(): never {
  throw new Error('the world is not there yet')
}
