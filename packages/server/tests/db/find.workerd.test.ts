import { describe, expect, it } from 'vitest'

import { idFactory, insertEntries, seedOwner, siteKey } from './support.ts'
import { contentDb, sqlStore } from '../support/store.ts'

const content = contentDb()

const T = '2026-10-12T10:00:00.000Z'
const BLOG = { collection: 'blog', locale: 'en', slug: 'edge-caching' }

describe('findEntry and findEntryById', () => {
  it('map every column of the entry, its head revision and its actor', async () => {
    const owner = await seedOwner(content, siteKey('find'))
    const id = idFactory()
    await insertEntries(content, owner, [
      {
        id: id('ent_a'),
        ...BLOG,
        translationGroup: 'edge-caching',
        updatedAt: '2026-10-12T10:00:00.000Z',
        revisions: [
          {
            id: id('rev_a'),
            markdown: '---\ntitle: Diseño\n---\n\n# Diseño del planificador 🚀\n',
            frontmatter: { title: 'Diseño', tags: ['b', 'a'], nested: { n: [1, 2.5, null] } },
            document: {
              nodes: [['h1', { id: 'diseño' }, 'Diseño del planificador 🚀']],
              frontmatter: { title: 'Diseño' },
              meta: { toc: true },
            },
            verdict: {
              ok: false,
              phase: 'write',
              errors: [
                {
                  contract: 'schema',
                  severity: 'error',
                  path: '/frontmatter/description',
                  message: 'Required',
                  fix: 'Add a description',
                  line: 2,
                },
              ],
              warnings: [],
              contractsHash: 'h1',
            },
            wordCount: 4,
            actorMeta: { client: { name: 'claude-code', version: '2.1' }, model: 'opus' },
            tags: ['b', 'a'],
            createdAt: '2026-10-12T09:30:00.000Z',
            translatedFrom: { locale: 'es', revisionId: id('rev_source') },
          },
        ],
      },
    ])
    const store = sqlStore(content)

    const byKey = await store.findEntry(owner.site, BLOG, 'head')
    const byId = await store.findEntryById(owner.site, id('ent_a'), 'head')

    expect(byKey).toEqual({
      entry: {
        id: id('ent_a'),
        collection: 'blog',
        locale: 'en',
        slug: 'edge-caching',
        parentId: null,
        parent: null,
        position: null,
        slugPath: 'edge-caching',
        translationGroup: 'edge-caching',
        publishedGroup: null,
        status: 'draft',
        version: 1,
        headRevision: id('rev_a'),
        publishedRevision: null,
        publishedAt: null,
        scheduledAt: null,
        deletedAt: null,
        updatedAt: '2026-10-12T10:00:00.000Z',
      },
      revision: {
        id: id('rev_a'),
        entryId: id('ent_a'),
        markdown: '---\ntitle: Diseño\n---\n\n# Diseño del planificador 🚀\n',
        frontmatter: { title: 'Diseño', tags: ['b', 'a'], nested: { n: [1, 2.5, null] } },
        document: {
          nodes: [['h1', { id: 'diseño' }, 'Diseño del planificador 🚀']],
          frontmatter: { title: 'Diseño' },
          meta: { toc: true },
        },
        comarkVersion: '0.7.0',
        pipelineVersion: '1',
        wordCount: 4,
        codeWords: 0,
        verdict: {
          ok: false,
          phase: 'write',
          errors: [
            {
              contract: 'schema',
              severity: 'error',
              path: '/frontmatter/description',
              message: 'Required',
              fix: 'Add a description',
              line: 2,
            },
          ],
          warnings: [],
          contractsHash: 'h1',
        },
        tags: ['a', 'b'],
        actor: {
          kind: 'token',
          userId: owner.actor.userId,
          tokenId: owner.actor.tokenId,
          meta: { client: { name: 'claude-code', version: '2.1' }, model: 'opus' },
        },
        translationGroup: 'edge-caching',
        translatedFrom: { locale: 'es', revisionId: id('rev_source') },
        createdAt: '2026-10-12T09:30:00.000Z',
      },
    })
    expect(byId).toEqual(byKey)
  })

  it('gives the head revision in the head view and the published one in the published view', async () => {
    const owner = await seedOwner(content, siteKey('views'))
    const id = idFactory()
    await insertEntries(content, owner, [
      {
        id: id('ent_a'),
        ...BLOG,
        updatedAt: '2026-10-12T12:00:00.000Z',
        revisions: [
          { id: id('rev_1'), markdown: 'live', tags: ['news'] },
          { id: id('rev_2'), markdown: 'draft', tags: ['wip', 'ideas'] },
        ],
        published: { revision: id('rev_1'), sortKey: '2026-10-01', at: '2026-10-01T08:00:00.000Z' },
      },
    ])
    const store = sqlStore(content)

    const head = await store.findEntry(owner.site, BLOG, 'head')
    const published = await store.findEntry(owner.site, BLOG, 'published')
    const publishedById = await store.findEntryById(owner.site, id('ent_a'), 'published')

    expect(head?.revision).toMatchObject({
      id: id('rev_2'),
      markdown: 'draft',
      tags: ['ideas', 'wip'],
    })
    expect(head?.entry).toMatchObject({
      status: 'published',
      headRevision: id('rev_2'),
      publishedRevision: id('rev_1'),
      publishedAt: '2026-10-01T08:00:00.000Z',
    })
    expect(published?.revision).toMatchObject({ id: id('rev_1'), markdown: 'live', tags: ['news'] })
    expect(published?.entry).toEqual(head?.entry)
    expect(publishedById).toEqual({ entry: published?.entry, revision: published?.revision })
    expect(Object.keys(published ?? {}).sort()).toEqual(['entry', 'revision'])
  })

  it('has no published view for an entry that is a draft', async () => {
    const owner = await seedOwner(content, siteKey('draft'))
    const id = idFactory()
    await insertEntries(content, owner, [
      { id: id('ent_a'), ...BLOG, updatedAt: '2026-10-12T10:00:00.000Z' },
    ])
    const store = sqlStore(content)

    expect(await store.findEntry(owner.site, BLOG, 'published')).toBeNull()
    expect(await store.findEntryById(owner.site, id('ent_a'), 'published')).toBeNull()
    expect((await store.findEntry(owner.site, BLOG, 'head'))?.entry.id).toBe(id('ent_a'))
  })

  it('answers null for an entry that is not there, whichever part of the key is wrong', async () => {
    const owner = await seedOwner(content, siteKey('missing'))
    const id = idFactory()
    await insertEntries(content, owner, [
      { id: id('ent_a'), ...BLOG, updatedAt: '2026-10-12T10:00:00.000Z' },
    ])
    const store = sqlStore(content)

    expect(await store.findEntry(owner.site, { ...BLOG, collection: 'docs' }, 'head')).toBeNull()
    expect(await store.findEntry(owner.site, { ...BLOG, locale: 'es' }, 'head')).toBeNull()
    expect(
      await store.findEntry(owner.site, { ...BLOG, slug: 'edge-caching-2' }, 'head'),
    ).toBeNull()
    expect(await store.findEntryById(owner.site, id('ent_missing'), 'head')).toBeNull()
    expect(await store.findEntry(owner.site, BLOG, 'head')).not.toBeNull()
  })

  it('reads the tags of a revision sorted by UTF-16 code unit, and none as an empty list', async () => {
    const owner = await seedOwner(content, siteKey('tags'))
    const id = idFactory()
    await insertEntries(content, owner, [
      {
        id: id('ent_a'),
        ...BLOG,
        updatedAt: '2026-10-12T10:00:00.000Z',
        revisions: [{ id: id('rev_a'), tags: ['zeta', 'Alpha', '\uFF20', 'mid', '🚀', 'alpha'] }],
      },
      {
        id: id('ent_b'),
        ...BLOG,
        slug: 'no-tags',
        updatedAt: '2026-10-12T10:00:00.000Z',
        revisions: [{ id: id('rev_b'), tags: [] }],
      },
    ])
    const store = sqlStore(content)

    expect((await store.findEntry(owner.site, BLOG, 'head'))?.revision.tags).toEqual([
      'Alpha',
      'alpha',
      'mid',
      'zeta',
      '🚀',
      '\uFF20',
    ])
    expect(
      (await store.findEntry(owner.site, { ...BLOG, slug: 'no-tags' }, 'head'))?.revision.tags,
    ).toEqual([])
  })
})

describe('listTranslations', () => {
  async function seedGroup() {
    const owner = await seedOwner(content, siteKey('translations'))
    const id = idFactory()
    const at = { at: '2026-10-01T08:00:00.000Z' }
    await insertEntries(content, owner, [
      {
        id: id('ent_pt'),
        locale: 'pt',
        slug: 'cache-na-borda',
        translationGroup: 'edge',
        updatedAt: '2026-10-12T10:00:00.000Z',
        revisions: [
          {
            id: id('rev_pt'),
            frontmatter: { title: 'pt' },
            tags: ['borda'],
            wordCount: 1,
            createdAt: T,
          },
        ],
      },
      {
        id: id('ent_en'),
        slug: 'edge-caching',
        translationGroup: 'edge',
        updatedAt: '2026-10-12T10:00:00.000Z',
        revisions: [
          {
            id: id('rev_en1'),
            frontmatter: { title: 'en live' },
            tags: ['edge'],
            wordCount: 1,
            createdAt: T,
          },
          {
            id: id('rev_en2'),
            frontmatter: { title: 'en draft' },
            tags: ['edge', 'wip'],
            wordCount: 1,
            createdAt: T,
          },
        ],
        published: { revision: id('rev_en1'), sortKey: 'k', ...at },
      },
      {
        id: id('ent_es'),
        locale: 'es',
        slug: 'cache-en-el-borde',
        translationGroup: 'edge',
        updatedAt: '2026-10-12T10:00:00.000Z',
        revisions: [
          {
            id: id('rev_es'),
            frontmatter: { title: 'es' },
            tags: ['borde'],
            wordCount: 1,
            createdAt: T,
          },
        ],
        published: { revision: id('rev_es'), sortKey: 'k', ...at },
      },
      {
        id: id('ent_fr'),
        locale: 'fr',
        slug: 'sans-groupe',
        updatedAt: '2026-10-12T10:00:00.000Z',
      },
      {
        id: id('ent_other'),
        slug: 'other',
        translationGroup: 'other',
        updatedAt: '2026-10-12T10:00:00.000Z',
      },
      {
        id: id('ent_docs'),
        collection: 'docs',
        slug: 'edge-caching',
        translationGroup: 'edge',
        updatedAt: '2026-10-12T10:00:00.000Z',
      },
    ])
    return { owner, id, store: sqlStore(content) }
  }

  it('lists every entry of the group in the head view, one per locale in order of locale, with its head revision', async () => {
    const { owner, id, store } = await seedGroup()

    const group = await store.listTranslations(owner.site, 'blog', 'edge', 'head')

    expect(group.map((view) => [view.entry.locale, view.entry.id])).toEqual([
      ['en', id('ent_en')],
      ['es', id('ent_es')],
      ['pt', id('ent_pt')],
    ])
    expect(group.map((view) => view.revision)).toEqual([
      {
        id: id('rev_en2'),
        frontmatter: { title: 'en draft' },
        tags: ['edge', 'wip'],
        wordCount: 1,
        codeWords: 0,
        createdAt: T,
      },
      {
        id: id('rev_es'),
        frontmatter: { title: 'es' },
        tags: ['borde'],
        wordCount: 1,
        codeWords: 0,
        createdAt: T,
      },
      {
        id: id('rev_pt'),
        frontmatter: { title: 'pt' },
        tags: ['borda'],
        wordCount: 1,
        codeWords: 0,
        createdAt: T,
      },
    ])
    expect(group.map((view) => view.entry.status)).toEqual(['published', 'published', 'draft'])
  })

  it('lists only the published entries of the group in the published view, each with its published revision', async () => {
    const { owner, id, store } = await seedGroup()

    const group = await store.listTranslations(owner.site, 'blog', 'edge', 'published')

    expect(group.map((view) => [view.entry.locale, view.entry.id])).toEqual([
      ['en', id('ent_en')],
      ['es', id('ent_es')],
    ])
    expect(group.map((view) => view.revision)).toEqual([
      {
        id: id('rev_en1'),
        frontmatter: { title: 'en live' },
        tags: ['edge'],
        wordCount: 1,
        codeWords: 0,
        createdAt: T,
      },
      {
        id: id('rev_es'),
        frontmatter: { title: 'es' },
        tags: ['borde'],
        wordCount: 1,
        codeWords: 0,
        createdAt: T,
      },
    ])
  })

  it('has nothing for a group that is not there, or that is in another collection', async () => {
    const { owner, id, store } = await seedGroup()

    expect(await store.listTranslations(owner.site, 'blog', 'nothing', 'head')).toEqual([])
    expect(await store.listTranslations(owner.site, 'news', 'edge', 'head')).toEqual([])
    expect(
      (await store.listTranslations(owner.site, 'docs', 'edge', 'head')).map(
        (view) => view.entry.id,
      ),
    ).toEqual([id('ent_docs')])
    expect(await store.listTranslations(owner.site, 'docs', 'edge', 'published')).toEqual([])
  })
})
