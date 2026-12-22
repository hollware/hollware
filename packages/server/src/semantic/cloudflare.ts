import type { Embedder, Semantic, VectorIndex, VectorMatch, VectorMetadata } from '../ports.ts'

export const DEFAULT_EMBEDDING_MODEL = '@cf/baai/bge-m3'

interface AiBinding {
  run(model: string, input: { text: string[] }): Promise<unknown>
}

interface VectorizeBinding {
  upsert(
    vectors: {
      id: string
      values: number[]
      metadata: Record<string, string | number | boolean>
    }[],
  ): Promise<unknown>
  deleteByIds(ids: string[]): Promise<unknown>
  getByIds(ids: string[]): Promise<{ id: string; values: number[] | Float32Array | Float64Array }[]>
  query(
    vector: number[],
    options: {
      topK: number
      filter?: Record<string, string | number | boolean | { $in: string[] } | { $nin: string[] }>
      returnMetadata?: 'all' | 'indexed' | 'none'
    },
  ): Promise<{ matches: { id: string; score: number; metadata?: Record<string, unknown> }[] }>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function workersAiEmbedder(ai: AiBinding, model: string): Embedder {
  return {
    model,
    async embed(texts) {
      if (texts.length === 0) return []
      const answer = await ai.run(model, { text: [...texts] })
      const data = isRecord(answer) ? answer['data'] : undefined
      if (!Array.isArray(data) || data.length !== texts.length) {
        throw new Error(`${model} answered no vector for each of ${texts.length} texts`)
      }
      return data.map((vector) => {
        if (!Array.isArray(vector)) throw new Error(`${model} answered a vector that is no list`)
        return vector.map(Number)
      })
    },
  }
}

function metadataOf(raw: Record<string, unknown> | undefined): VectorMetadata | null {
  if (raw === undefined) return null
  const { site, entry, collection, locale, piece, excerpt } = raw
  if (
    typeof excerpt !== 'string' ||
    typeof site !== 'string' ||
    typeof entry !== 'string' ||
    typeof collection !== 'string' ||
    typeof locale !== 'string' ||
    typeof piece !== 'number'
  ) {
    return null
  }
  return { site, entry, collection, locale, piece, excerpt }
}

const FILTER_BYTES = 2_000

const MOST_WITH_METADATA = 50

const encoder = new TextEncoder()

const sizeOf = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength

function within(values: readonly string[], bytes: number): string[][] {
  const parts: string[][] = [[]]
  let held = 0
  for (const value of values) {
    const size = sizeOf(value) + 1
    if (held > 0 && held + size > bytes) {
      parts.push([])
      held = 0
    }
    parts.at(-1)?.push(value)
    held += size
  }
  return parts
}

type Filter = Record<string, string | number | { $in: string[] }>

function filtersOf(options: Parameters<VectorIndex['query']>[1]): Filter[] {
  const locales = options.locales ?? (options.locale === undefined ? undefined : [options.locale])
  const base: Filter = {
    site: options.site,
    ...(options.summariesOnly === true ? { piece: 0 } : {}),
  }
  const left = FILTER_BYTES - sizeOf({ ...base, collection: { $in: [] }, locale: { $in: [] } })
  const named = within(locales ?? [], left / 2)
  return named.flatMap((some) =>
    within(options.collections ?? [], left - sizeOf(some)).map((collections) => ({
      ...base,
      ...(options.collections === undefined ? {} : { collection: { $in: collections } }),
      ...(locales === undefined
        ? {}
        : { locale: options.locales === undefined ? options.locale : { $in: some } }),
    })),
  )
}

function leavingOut(
  filter: Filter,
  seen: readonly string[],
  placeOf: (entry: string) => VectorMetadata | undefined,
): { filter: Filter; seen: string[] }[] {
  if (sizeOf({ ...filter, entry: { $nin: seen } }) <= FILTER_BYTES)
    return [{ filter, seen: [...seen] }]
  for (const key of ['collection', 'locale'] as const) {
    const names = filter[key]
    if (typeof names !== 'object' || names.$in.length < 2) continue
    const half = Math.ceil(names.$in.length / 2)
    return [names.$in.slice(0, half), names.$in.slice(half)].flatMap((some) =>
      leavingOut(
        { ...filter, [key]: { $in: some } },
        seen.filter((entry) => some.includes(placeOf(entry)?.[key] ?? '')),
        placeOf,
      ),
    )
  }
  return []
}

export function vectorizeIndex(binding: VectorizeBinding): VectorIndex {
  return {
    async upsert(vectors) {
      if (vectors.length === 0) return
      await binding.upsert(
        vectors.map((vector) => ({
          id: vector.id,
          values: [...vector.values],
          metadata: { ...vector.metadata },
        })),
      )
    },
    async remove(ids) {
      if (ids.length > 0) await binding.deleteByIds([...ids])
    },
    async get(ids) {
      if (ids.length === 0) return []
      const found = await binding.getByIds([...ids])
      return found.map((vector) => ({ id: vector.id, values: Array.from(vector.values) }))
    },
    async query(values, options) {
      let topK =
        options.summariesOnly === true ? options.topK : Math.max(options.topK, MOST_WITH_METADATA)
      const usable = (match: { id: string; score: number; metadata?: Record<string, unknown> }) => {
        const metadata = metadataOf(match.metadata)
        if (metadata === null || metadata.site !== options.site) return null
        if (options.summariesOnly === true && metadata.piece !== 0) return null
        if (options.collections?.includes(metadata.collection) === false) return null
        if (!(options.locales ?? [options.locale ?? metadata.locale]).includes(metadata.locale))
          return null
        return { id: match.id, score: match.score, metadata }
      }
      const best = new Map<string, VectorMatch>()
      let asking = filtersOf(options).map((filter) => ({ filter, seen: [] as string[] }))
      for (let round = 0; asking.length > 0 && round <= options.topK; round += 1) {
        const answers = await Promise.all(
          asking.map(({ filter, seen }) =>
            binding.query([...values], {
              topK,
              returnMetadata: 'all',
              filter: seen.length === 0 ? filter : { ...filter, entry: { $nin: seen } },
            }),
          ),
        )
        if (
          topK < MOST_WITH_METADATA &&
          answers.some(
            ({ matches }) =>
              matches.length === topK && matches.some((match) => usable(match) === null),
          )
        ) {
          topK = MOST_WITH_METADATA
          continue
        }
        const full = answers.flatMap(({ matches }, at) => {
          const seen = new Set(asking[at]?.seen)
          for (const match of matches) {
            const kept = usable(match)
            if (kept === null) continue
            seen.add(kept.metadata.entry)
            if (!best.has(kept.metadata.entry)) best.set(kept.metadata.entry, kept)
          }
          const floor = matches.at(-1)?.score
          const filter = asking[at]?.filter
          const before = asking[at]?.seen.length ?? 0
          if (matches.length < topK || floor === undefined || filter === undefined) return []
          return seen.size > before ? [{ filter, seen: [...seen], floor }] : []
        })
        const ranked = [...best.values()].sort((a, b) => b.score - a.score)
        const least = ranked.length < options.topK ? undefined : ranked[options.topK - 1]?.score
        asking = full
          .filter(({ floor }) => least === undefined || floor > least)
          .flatMap(({ filter, seen }) =>
            leavingOut(filter, seen, (entry) => best.get(entry)?.metadata),
          )
      }
      return [...best.values()].sort((a, b) => b.score - a.score).slice(0, options.topK)
    },
  }
}

export function semanticOf(env: object, model: string): Semantic | null {
  const ai: unknown = Reflect.get(env, 'AI')
  const vectorize: unknown = Reflect.get(env, 'VECTORIZE')
  if (!isRecord(ai) || typeof ai['run'] !== 'function') return null
  if (!isRecord(vectorize) || typeof vectorize['query'] !== 'function') return null
  return {
    embedder: workersAiEmbedder(ai as unknown as AiBinding, model),
    index: vectorizeIndex(vectorize as unknown as VectorizeBinding),
  }
}

export function semanticOfEnv(env: object): Semantic | null {
  const model: unknown = Reflect.get(env, 'HOLLWARE_EMBEDDING_MODEL')
  return semanticOf(
    env,
    typeof model === 'string' && model !== '' ? model : DEFAULT_EMBEDDING_MODEL,
  )
}
