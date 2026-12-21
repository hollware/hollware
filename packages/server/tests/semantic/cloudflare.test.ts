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

function filtering(stored: readonly { id: string; score: number; metadata: object }[]) {
  const passes = (filter: unknown, value: unknown): boolean => {
    if (typeof filter !== 'object' || filter === null) return filter === value
    if ('$nin' in filter && Array.isArray(filter.$nin)) return !filter.$nin.includes(value)
    return '$in' in filter && Array.isArray(filter.$in) && filter.$in.includes(value)
  }
  const filters: object[] = []
  const index = vectorizeIndex({
    ...fakeVectorize([]),
    query: async (_values, { topK, filter = {} }) => {
      filters.push(filter)
      return {
        matches: stored
          .filter(({ metadata }) =>
            Object.entries(filter).every(([key, value]) =>
              passes(value, Reflect.get(metadata, key)),
            ),
          )
          .map((match) => ({ ...match, metadata: { ...match.metadata } }))
          .slice(0, topK),
      }
    },
  })
  return { index, filters }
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
  it('looks past a full page of unusable summary metadata', async () => {
    const { index } = filtering([
      { id: 'bad', score: 1, metadata: { ...METADATA, excerpt: null } },
      { id: 'good', score: 0.9, metadata: { ...METADATA, entry: 'ent_2' } },
    ])
    expect(
      (await index.query([1], { site: 'blog', topK: 1, summariesOnly: true })).map(
        (match) => match.id,
      ),
    ).toEqual(['good'])
  })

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
    await index.query([1], { topK: 6, site: 'blog', summariesOnly: true })

    expect(vectorize.queries.map((query) => query.options)).toEqual([
      { topK: 50, returnMetadata: 'all', filter: { site: 'blog' } },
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
        topK: 50,
        returnMetadata: 'all',
        filter: { site: 'blog', locale: { $in: ['es', 'en'] } },
      },
      { topK: 6, returnMetadata: 'all', filter: { site: 'blog', piece: 0 } },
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

  const ENTRY_A = 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VA'
  const ENTRY_B = 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VB'
  const ENTRY_C = 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VC'
  const ENTRY_D = 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VD'
  const pieceOf = (entry: string, at: number, score: number, collection = 'posts') => ({
    id: `${entry}:${at}`,
    score,
    metadata: { ...METADATA, entry, piece: at, collection },
  })
  const sizes = (filters: readonly object[]) =>
    filters.filter((filter) => new TextEncoder().encode(JSON.stringify(filter)).length > 2000)

  it.for([
    ['one filter', 20, undefined],
    ['one filter', 50, undefined],
    ['several filters', 50, 80],
    ['several filters', 120, 80],
  ] as const)(
    'with %s, finds the next entry below %i pieces of another, and asks again without the entries it found',
    async ([, pieces, many]) => {
      const collections =
        many === undefined
          ? undefined
          : Array.from({ length: many }, (_, at) => `a-long-collection-name-${at}`)
      const first = collections?.[0]
      const { index, filters } = filtering([
        ...Array.from({ length: pieces }, (_, at) => pieceOf(ENTRY_A, at, 0.99 - at / 1000, first)),
        pieceOf(ENTRY_B, 0, 0.91, first),
        pieceOf(ENTRY_B, 1, 0.9, first),
        pieceOf(ENTRY_C, 0, 0.1, collections?.at(-1)),
      ])

      const found = await index.query([1], {
        topK: 2,
        site: METADATA.site,
        locale: METADATA.locale,
        ...(collections === undefined ? {} : { collections }),
      })

      expect(found.map(({ id }) => id)).toEqual([`${ENTRY_A}:0`, `${ENTRY_B}:0`])
      expect(filters.flatMap((filter) => Reflect.get(filter, 'entry') ?? [])).toEqual(
        pieces < 50 ? [] : [{ $nin: [ENTRY_A] }],
      )
      expect(sizes(filters)).toEqual([])
    },
  )

  it('asks again in two halves of a filter that the entries to leave out do not fit in, by collection', async () => {
    const collections = Array.from({ length: 80 }, (_, at) => `a-long-collection-name-${at}`)
    const { index, filters } = filtering([
      ...Array.from({ length: 50 }, (_, at) =>
        pieceOf(ENTRY_A, at, 0.99 - at / 1000, collections[0]),
      ),
      pieceOf(ENTRY_B, 0, 0.91, collections[50]),
      pieceOf(ENTRY_C, 0, 0.1, collections[79]),
    ])

    const found = await index.query([1], {
      topK: 2,
      site: METADATA.site,
      locale: METADATA.locale,
      collections,
    })

    const halves = filters.slice(2).map((filter) => {
      const asked: unknown = Reflect.get(filter, 'collection')
      const names: unknown =
        typeof asked === 'object' && asked !== null ? Reflect.get(asked, '$in') : []
      return Array.isArray(names)
        ? [names.includes(collections[0]), names.includes(collections[50])]
        : []
    })
    expect([found.map(({ id }) => id), halves, sizes(filters)]).toEqual([
      [`${ENTRY_A}:0`, `${ENTRY_B}:0`],
      [
        [true, false],
        [false, true],
      ],
      [],
    ])
  })

  it('asks again in two halves of a filter that the entries to leave out do not fit in, by locale', async () => {
    const locales = Array.from({ length: 40 }, (_, at) => `a-long-locale-name-${at}`)
    const entries = Array.from(
      { length: 30 },
      (_, at) => `ent_01JAB3XQ8ZK4M6N2P5R7S9T${String(at).padStart(3, '0')}`,
    )
    const placed = (entry: string, at: number, score: number, locale = locales[0]) => {
      const one = pieceOf(entry, at, score)
      return { ...one, metadata: { ...one.metadata, locale } }
    }
    const { index, filters } = filtering([
      ...entries.flatMap((entry, which) =>
        Array.from({ length: which < 20 ? 2 : 1 }, (_, at) =>
          placed(entry, at, 0.99 - which / 100 - at / 1000),
        ),
      ),
      placed(ENTRY_B, 0, 0.05, locales[30]),
    ])

    const found = await index.query([1], {
      topK: 40,
      site: METADATA.site,
      locales,
      collections: ['posts'],
    })

    expect([found.length, found.at(-1)?.id, sizes(filters)]).toEqual([31, `${ENTRY_B}:0`, []])
  })

  it('asks again while each full answer leaves out more entries, and stops at one that finds none', async () => {
    const full = [ENTRY_A, ENTRY_B, ENTRY_C, ENTRY_D, 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VE']
    const last = 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VF'
    const { index, filters } = filtering([
      ...full.flatMap((entry, which) =>
        Array.from({ length: 50 }, (_, at) => pieceOf(entry, at, 0.99 - which / 10 - at / 1000)),
      ),
      pieceOf(last, 0, 0.3),
    ])
    const { index: unusable, filters: once } = filtering(
      Array.from({ length: 50 }, (_, at) => ({
        id: `ent_junk:${at}`,
        score: 0.9,
        metadata: { site: METADATA.site, entry: 'ent_junk' },
      })),
    )

    const found = await index.query([1], { topK: 20, site: METADATA.site })
    const none = await unusable.query([1], { topK: 20, site: METADATA.site })

    expect(found.map(({ id }) => id)).toEqual([...full, last].map((entry) => `${entry}:0`))
    expect(filters.map((filter) => Reflect.get(filter, 'entry') ?? null)).toEqual([
      null,
      ...full.map((_, at) => ({ $nin: full.slice(0, at + 1) })),
    ])
    expect([none, once.length]).toEqual([[], 1])
  })

  it('asks again for each of twenty entries whose pieces fill every answer, and finds the last', async () => {
    const entries = Array.from(
      { length: 20 },
      (_, at) => `ent_01JAB3XQ8ZK4M6N2P5R7S9T${String(at).padStart(3, '0')}`,
    )
    const { index, filters } = filtering(
      entries.flatMap((entry, which) =>
        Array.from({ length: 50 }, (_, at) => pieceOf(entry, at, 0.99 - which / 100 - at / 10_000)),
      ),
    )

    const found = await index.query([1], { topK: 20, site: METADATA.site })

    expect([found.length, found.at(-1)?.id, filters.length]).toEqual([20, `${entries[19]}:0`, 20])
  })

  it('asks no more after an answer that leaves out none of the entries it was told to', async () => {
    const asked: object[] = []
    const index = vectorizeIndex({
      ...fakeVectorize([]),
      query: async (_values, options) => {
        asked.push(options)
        return {
          matches: Array.from({ length: 50 }, (_, at) => pieceOf(ENTRY_A, at, 0.99 - at / 1000)),
        }
      },
    })

    const found = await index.query([1], { topK: 20, site: METADATA.site })

    expect([found.map(({ id }) => id), asked.length]).toEqual([[`${ENTRY_A}:0`], 2])
  })

  it.for([
    [60, 2, ['ent_0:0', 'ent_1:0']],
    [3, 5, ['ent_0:0', 'ent_1:0', 'ent_2:0']],
  ] as const)(
    'asks once of %i entries for %i, when its answer is not full or what it found ranks above all it left out',
    async ([count, topK, expected]) => {
      const { index, filters } = filtering(
        Array.from({ length: count }, (_, at) => ({
          id: `ent_${at}:0`,
          score: 0.9 - at / 100,
          metadata: { ...METADATA, entry: `ent_${at}` },
        })),
      )

      const found = await index.query([1], { topK, site: METADATA.site })

      expect([found.map(({ id }) => id), filters.length]).toEqual([expected, 1])
    },
  )

  it('asks no more when the entries to leave out do not fit in a filter', async () => {
    const entries = Array.from({ length: 19 }, (_, at) => `ent_${'x'.repeat(100)}${at}`)
    const { index, filters } = filtering([
      ...Array.from({ length: 50 }, (_, at) => ({
        id: `${entries[at % 19]}:${at}`,
        score: 0.9 - at / 100,
        metadata: { ...METADATA, entry: entries[at % 19], piece: at },
      })),
      { id: 'ent_last:0', score: 0.1, metadata: { ...METADATA, entry: 'ent_last' } },
    ])

    const found = await index.query([1], { topK: 20, site: METADATA.site })

    expect([found.length, filters.length]).toEqual([19, 1])
  })

  it('leaves out a match the index answers outside of what was asked', async () => {
    const index = vectorizeIndex(
      fakeVectorize([
        { id: 'asked', score: 0.9, metadata: METADATA },
        {
          id: 'elsewhere',
          score: 0.8,
          metadata: { ...METADATA, entry: 'ent_2', collection: 'other' },
        },
        { id: 'untranslated', score: 0.7, metadata: { ...METADATA, entry: 'ent_3', locale: 'fr' } },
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
        topK: 50,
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
