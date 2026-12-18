import { describe, expect, it } from 'vite-plus/test'

import {
  semanticOf,
  semanticOfEnv,
  vectorizeIndex,
  workersAiEmbedder,
} from '../../src/semantic/cloudflare.ts'

function fakeAi(answer: unknown) {
  const runs: { model: string; input: unknown }[] = []
  return {
    runs,
    async run(model: string, input: { text: string[] }) {
      runs.push({ model, input })
      return answer
    },
  }
}

function fakeVectorize(
  matches: { id: string; score: number; metadata?: Record<string, unknown> }[],
) {
  const queries: { vector: number[]; options: unknown }[] = []
  const deleted: string[][] = []
  const fetched: string[][] = []
  return {
    queries,
    deleted,
    fetched,
    async getByIds(ids: string[]) {
      fetched.push(ids)
      return ids
        .filter((id) => id !== 'gone')
        .map((id) => ({ id, values: new Float32Array([0.5, 0.25]) }))
    },
    async upsert() {
      return {}
    },
    async deleteByIds(ids: string[]) {
      deleted.push(ids)
      return {}
    },
    async query(vector: number[], options: unknown) {
      queries.push({ vector, options })
      return { matches }
    },
  }
}

const METADATA = {
  site: 'blog',
  entry: 'ent_1',
  collection: 'posts',
  locale: 'en',
  piece: 0,
  excerpt: 'Caching at the edge',
}

describe('the Workers AI embedder', () => {
  it('asks the model for every text at once and answers its vectors', async () => {
    const ai = fakeAi({
      shape: [2, 2],
      data: [
        [1, 2],
        [3, 4],
      ],
    })

    const vectors = await workersAiEmbedder(ai, '@cf/baai/bge-m3').embed(['one', 'two'])

    expect(vectors).toEqual([
      [1, 2],
      [3, 4],
    ])
    expect(ai.runs).toEqual([{ model: '@cf/baai/bge-m3', input: { text: ['one', 'two'] } }])
  })

  it('refuses an answer without a vector per text, and asks nothing for no text', async () => {
    const ai = fakeAi({ data: [[1, 2]] })
    const embedder = workersAiEmbedder(ai, 'model')

    await expect(embedder.embed(['one', 'two'])).rejects.toThrow(
      'model answered no vector for each of 2 texts',
    )
    expect(await embedder.embed([])).toEqual([])
    expect(ai.runs).toHaveLength(1)
  })
})

describe('the Vectorize index', () => {
  it('narrows a query to the site, and to what is asked', async () => {
    const vectorize = fakeVectorize([])
    const index = vectorizeIndex(vectorize)

    await index.query([1], { topK: 5, site: 'blog' })
    await index.query([1], {
      topK: 3,
      site: 'blog',
      collections: ['posts', 'posts@2'],
      locale: 'es',
      summariesOnly: true,
    })
    await index.query([1], { topK: 2, site: 'blog', locales: ['es', 'en'] })

    expect(vectorize.queries.map((query) => query.options)).toEqual([
      { topK: 5, returnMetadata: 'all', filter: { site: 'blog' } },
      {
        topK: 3,
        returnMetadata: 'all',
        filter: {
          site: 'blog',
          collection: { $in: ['posts', 'posts@2'] },
          locale: 'es',
          piece: 0,
        },
      },
      {
        topK: 2,
        returnMetadata: 'all',
        filter: { site: 'blog', locale: { $in: ['es', 'en'] } },
      },
    ])
  })

  it('finds the nearest of what was asked for, with more names than one filter holds', async () => {
    const collections = Array.from({ length: 100 }, (_, at) => `a-long-collection-name-${at}`)
    const locales = Array.from({ length: 100 }, (_, at) => `a-long-locale-name-${at}`)
    const matches = [
      {
        id: 'far',
        score: 0.2,
        metadata: {
          ...METADATA,
          entry: 'ent_far',
          collection: 'a-long-collection-name-0',
          locale: 'a-long-locale-name-99',
        },
      },
      ...Array.from({ length: 5 }, (_, at) => ({
        id: `other-${at}`,
        score: 0.9,
        metadata: { ...METADATA, collection: 'other', locale: 'a-long-locale-name-0' },
      })),
      {
        id: 'near',
        score: 0.5,
        metadata: {
          ...METADATA,
          collection: 'a-long-collection-name-99',
          locale: 'a-long-locale-name-0',
        },
      },
      {
        id: 'elsewhere',
        score: 0.4,
        metadata: { ...METADATA, collection: 'a-long-collection-name-1', locale: 'fr' },
      },
    ]
    const filters: object[] = []
    const passes = (filter: unknown, value: unknown): boolean =>
      typeof filter === 'object' && filter !== null && '$in' in filter && Array.isArray(filter.$in)
        ? filter.$in.includes(value)
        : filter === value
    const index = vectorizeIndex({
      ...fakeVectorize([]),
      query: async (_values, { topK, filter = {} }) => {
        filters.push(filter)
        return {
          matches: matches
            .filter(({ metadata }) =>
              Object.entries(filter).every(([key, value]) =>
                passes(value, Reflect.get(metadata, key)),
              ),
            )
            .sort((a, b) => b.score - a.score)
            .slice(0, topK),
        }
      },
    })
    const found = async (topK: number) =>
      (await index.query([1], { topK, site: METADATA.site, collections, locales })).map(
        ({ id }) => id,
      )

    expect([await found(5), await found(1)]).toEqual([['near', 'far'], ['near']])
    expect(
      filters.filter((filter) => new TextEncoder().encode(JSON.stringify(filter)).length > 2048),
    ).toEqual([])
    expect(filters.length).toBeLessThan(20)
  })

  it('counts each entry once, by its nearest piece, when it asks with several filters', async () => {
    const collections = Array.from({ length: 80 }, (_, at) => `a-long-collection-name-${at}`)
    const piece = (entry: string, at: number, score: number, collection = collections[0]) => ({
      id: `${entry}:${at}`,
      score,
      metadata: { ...METADATA, entry, piece: at, collection },
    })
    let asked = 0
    const index = vectorizeIndex({
      ...fakeVectorize([]),
      query: async () => {
        asked += 1
        return {
          matches:
            asked === 1
              ? [piece('ent_1', 2, 0.9), piece('ent_1', 0, 0.8)]
              : asked === 2
                ? [piece('ent_2', 1, 0.7, collections.at(-1)), piece('ent_3', 1, 0.6)]
                : [],
        }
      },
    })

    const found = await index.query([1], { topK: 2, site: METADATA.site, collections })

    expect(found.map(({ id }) => id)).toEqual(['ent_1:2', 'ent_2:1'])
  })

  it('finds a distinct entry just below the pieces of another that fill a filter’s first matches', async () => {
    const collections = Array.from({ length: 80 }, (_, at) => `a-long-collection-name-${at}`)
    const piece = (entry: string, at: number, score: number, collection = collections[0]) => ({
      id: `${entry}:${at}`,
      score,
      metadata: { ...METADATA, entry, piece: at, collection },
    })
    const first = [piece('ent_a', 0, 0.99), piece('ent_a', 1, 0.98), piece('ent_b', 0, 0.97)]
    const asked: number[] = []
    const index = vectorizeIndex({
      ...fakeVectorize([]),
      query: async (_values, { topK }) => {
        asked.push(topK)
        return {
          matches: (asked.length === 1
            ? first
            : [piece('ent_c', 0, 0.2, collections.at(-1))]
          ).slice(0, topK),
        }
      },
    })

    const found = await index.query([1], { topK: 2, site: METADATA.site, collections })

    expect(found.map(({ id }) => id)).toEqual(['ent_a:0', 'ent_b:0'])
    expect(asked).toEqual([50, 50])
  })

  it('leaves out a match the index answers outside of what was asked', async () => {
    const index = vectorizeIndex(
      fakeVectorize([
        { id: 'asked', score: 0.9, metadata: METADATA },
        { id: 'elsewhere', score: 0.8, metadata: { ...METADATA, collection: 'other' } },
        { id: 'untranslated', score: 0.7, metadata: { ...METADATA, locale: 'fr' } },
      ]),
    )
    const asked = { topK: 5, site: 'blog', collections: [METADATA.collection] }

    expect([
      (await index.query([1], { ...asked, locale: METADATA.locale })).map(({ id }) => id),
      (await index.query([1], { ...asked, locales: [METADATA.locale] })).map(({ id }) => id),
    ]).toEqual([['asked'], ['asked']])
  })

  it('answers the matches whose metadata is Hollware’s, and only those', async () => {
    const index = vectorizeIndex(
      fakeVectorize([
        { id: 'ent_1:0', score: 0.9, metadata: METADATA },
        { id: 'stranger', score: 0.8, metadata: { site: 'blog' } },
        { id: 'bare', score: 0.7 },
      ]),
    )

    expect(await index.query([1], { topK: 5, site: 'blog' })).toEqual([
      { id: 'ent_1:0', score: 0.9, metadata: METADATA },
    ])
  })

  it.each([
    ['has no metadata of Hollware', { site: 'blog' }, {}],
    ['is of another site', { ...METADATA, site: 'other' }, {}],
    ['is no summary', { ...METADATA, piece: 2 }, { summariesOnly: true }],
  ])(
    'gives the place of a match that %s to the next one, of another filter',
    async (_, metadata, extra) => {
      let asked = 0
      const index = vectorizeIndex({
        ...fakeVectorize([]),
        query: async () => {
          asked += 1
          return {
            matches: [
              asked === 1
                ? { id: 'unusable', score: 0.9, metadata }
                : { id: 'asked', score: 0.8, metadata: { ...METADATA, piece: 0 } },
            ],
          }
        },
      })
      const collections = [
        METADATA.collection,
        ...Array.from({ length: 80 }, (_unused, at) => `a-long-collection-name-${at}`),
      ]

      const found = await index.query([1], { topK: 1, site: METADATA.site, collections, ...extra })

      expect(asked).toBeGreaterThan(1)
      expect(found.map(({ id }) => id)).toEqual(['asked'])
    },
  )

  it('asks for the list of locales when it is given one locale too', async () => {
    const vectorize = fakeVectorize([])

    await vectorizeIndex(vectorize).query([1], {
      topK: 1,
      site: 'blog',
      locale: 'en',
      locales: ['es', 'fr'],
    })

    expect(vectorize.queries.map(({ options }) => options)).toEqual([
      {
        topK: 1,
        returnMetadata: 'all',
        filter: { site: 'blog', locale: { $in: ['es', 'fr'] } },
      },
    ])
  })

  it('removes by id, and calls nothing for no id', async () => {
    const vectorize = fakeVectorize([])
    const index = vectorizeIndex(vectorize)

    await index.remove([])
    await index.remove(['ent_1:0', 'ent_1:1'])

    expect(vectorize.deleted).toEqual([['ent_1:0', 'ent_1:1']])
  })
})

describe('the Vectorize index, read back', () => {
  it('answers the values of the vectors it has, as numbers, and asks nothing for no id', async () => {
    const vectorize = fakeVectorize([])
    const index = vectorizeIndex(vectorize)

    expect(await index.get([])).toEqual([])
    expect(await index.get(['ent_1:0', 'gone'])).toEqual([{ id: 'ent_1:0', values: [0.5, 0.25] }])
    expect(vectorize.fetched).toEqual([['ent_1:0', 'gone']])
  })
})

describe('semanticOf', () => {
  it('needs both bindings', () => {
    const ai = fakeAi({ data: [] })
    const vectorize = fakeVectorize([])

    expect(semanticOf({}, 'model')).toBeNull()
    expect(semanticOf({ AI: ai }, 'model')).toBeNull()
    expect(semanticOf({ VECTORIZE: vectorize }, 'model')).toBeNull()
    expect(semanticOf({ AI: ai, VECTORIZE: vectorize }, 'model')?.embedder.model).toBe('model')
  })
})

describe('semanticOfEnv', () => {
  it('takes the model of HOLLWARE_EMBEDDING_MODEL, and bge-m3 without it', () => {
    const bindings = { AI: fakeAi({ data: [] }), VECTORIZE: fakeVectorize([]) }

    expect(semanticOfEnv(bindings)?.embedder.model).toBe('@cf/baai/bge-m3')
    expect(
      semanticOfEnv({ ...bindings, HOLLWARE_EMBEDDING_MODEL: '@cf/qwen/qwen3-embedding-0.6b' })
        ?.embedder.model,
    ).toBe('@cf/qwen/qwen3-embedding-0.6b')
  })
})
