import { HollwareError, siteDefinitionData } from '@hollware/core'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

import type { ContentStore, EntryView } from '../../src/ports.ts'
import { siteDb } from '../../src/site/content.ts'
import { createStructureStore } from '../../src/structure/store.ts'
import { fixedClock, newRevision, seedOwner, siteKey, type Owner } from '../db/support.ts'
import { storeOf } from '../support/store.ts'

const NOW = '2026-12-13T10:00:00.000Z'

const DOCS = {
  schema: { type: 'object', properties: { title: { type: 'string' } } },
  routes: { en: '/docs/:contentVersion/:slug/' },
}

function definition(maintenance: { readonly docs: string; readonly 'docs@2': string }) {
  return siteDefinitionData.parse({
    locales: ['en'],
    defaultLocale: 'en',
    collections: { docs: DOCS, 'docs@2': DOCS, 'docs@3': DOCS },
    contentVersions: {
      docs: {
        next: 4,
        aliases: { stable: '3.x' },
        versions: {
          docs: { key: '1.x', order: 1, maintenance: maintenance.docs },
          'docs@2': { key: '2.x', order: 2, maintenance: maintenance['docs@2'] },
          'docs@3': { key: '3.x', order: 3 },
        },
      },
    },
  })
}

async function saved(
  answer: Promise<{ readonly outcome: string; readonly view?: EntryView }>,
): Promise<EntryView> {
  const result = await answer
  if (result.outcome !== 'saved' || result.view === undefined) {
    throw new Error(`Not saved: ${JSON.stringify(result)}`)
  }
  return result.view
}

async function refusal(answer: Promise<unknown>): Promise<unknown> {
  try {
    return { answered: await answer }
  } catch (error) {
    if (!(error instanceof HollwareError)) throw error
    return { code: error.code, message: error.message, fix: error.fix }
  }
}

const ARCHIVED = {
  code: 'archived',
  message: 'This version of the collection is archived: its entries are read, never written.',
  fix: 'Write to a version that is not archived.',
}

async function siteWithVersions(): Promise<{ owner: Owner; store: ContentStore }> {
  const owner = await seedOwner(env.DB, siteKey('archived'))
  await env.DB.prepare('UPDATE sites SET definition = ?1, version = 1 WHERE id = ?2')
    .bind(JSON.stringify(definition({ docs: 'supported', 'docs@2': 'supported' })), owner.site)
    .run()
  return { owner, store: storeOf(env.DB, fixedClock(NOW).clock) }
}

const pageKeys = async (site: string) =>
  (
    await siteDb(env, site)
      .prepare('SELECT id, page_key FROM entries WHERE site_id = ?1 ORDER BY slug')
      .bind(site)
      .all<{ id: string; page_key: string | null }>()
  ).results

it('gives an entry born in a ChangeSet its own id as its page key', async () => {
  const { owner, store } = await siteWithVersions()
  const changeset = await store.createChangeset(owner.site, { title: 'New', actor: owner.actor })
  const born = await saved(
    store.createEntryIn(owner.site, changeset.id, {
      collection: 'docs',
      locale: 'en',
      slug: 'born',
      translationGroup: null,
      revision: newRevision(owner.actor),
    }),
  )

  expect(await pageKeys(owner.site)).toEqual([{ id: born.entry.id, page_key: born.entry.id }])
})

it('refuses as archived every write to an entry of an archived version, and writes those of a supported one', async () => {
  const { owner, store } = await siteWithVersions()
  const entryIn = (collection: string, slug: string) =>
    saved(
      store.createEntry(owner.site, {
        collection,
        locale: 'en',
        slug,
        translationGroup: null,
        revision: newRevision(owner.actor),
      }),
    )
  const first = await entryIn('docs', 'first')
  const second = await entryIn('docs@2', 'second')
  const third = await entryIn('docs@3', 'third')
  const written = await createStructureStore(
    env.DB,
    () => new Date(NOW),
    (site) => siteDb(env, site),
  ).write({
    site: owner.site,
    expected: 1,
    definition: definition({ docs: 'archived', 'docs@2': 'archived' }),
    actor: { userId: owner.actor.userId, meta: null },
  })
  const revise = (view: EntryView) =>
    store.appendRevision(owner.site, {
      entryId: view.entry.id,
      expectedVersion: 1,
      translationGroup: null,
      revision: newRevision(owner.actor, { markdown: '---\ntitle: Again\n---\n\nAgain\n' }),
    })
  const changeset = await store.createChangeset(owner.site, { title: 'Late', actor: owner.actor })

  expect(written).toBe('written')
  expect(await refusal(revise(first))).toEqual(ARCHIVED)
  expect(await refusal(revise(second))).toEqual(ARCHIVED)
  expect(await refusal(entryIn('docs@2', 'fourth'))).toEqual(ARCHIVED)
  expect(
    await refusal(
      store.reviseIn(owner.site, changeset.id, {
        entryId: second.entry.id,
        expectedVersion: 1,
        translationGroup: null,
        revision: newRevision(owner.actor),
      }),
    ),
  ).toEqual(ARCHIVED)
  expect((await saved(revise(third))).entry.version).toBe(2)
  expect((await entryIn('docs@3', 'fifth')).entry.collection).toBe('docs@3')
})
