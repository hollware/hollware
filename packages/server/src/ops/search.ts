import { chunksOf, type Chunk } from '@hollware/core'
import type { SearchHit } from '../ports.ts'
import { withFields } from './answers.ts'
import { summaryFor } from './automatic.ts'
import { forReaders } from './asset-reads.ts'
import { collectionOfEntry, fallbacksOf, requireCollection, requireLocale } from './collections.ts'
import { entryPath } from './event.ts'
import type { OperationContext, OperationHandler } from './types.ts'
import { fuse, semanticSearch, SEMANTIC_TOP_K } from './semantic-search.ts'

function coveredOf(
  context: OperationContext,
  scope: readonly string[] | undefined,
): readonly string[] | undefined {
  const covered = context.within?.collections
  if (covered === undefined || covered === null) return scope
  return (scope ?? [...context.site.collections.keys()]).filter((name) =>
    covered.includes(name.split('@')[0] ?? name),
  )
}

export const search: OperationHandler<'search'> = async (input, context) => {
  if (input.collection !== undefined) requireCollection(context.site, input.collection)
  if (input.locale !== undefined) requireLocale(context.site, input.locale)
  const collections = coveredOf(
    context,
    input.collection !== undefined
      ? [input.collection]
      : context.site.families.size === 0 && input.contentVersion === undefined
        ? undefined
        : (await import('./versions.ts')).searchScope(context, input.contentVersion),
  )
  if (collections?.length === 0) return { outcome: 'ok', mode: 'fulltext', results: [] }
  const paths = context.within?.paths ?? null
  const fallbacks =
    input.locale === undefined ? [] : fallbacksOf(context, input.locale, input.fallback)
  const chain = input.locale === undefined ? [] : [input.locale, ...fallbacks]
  const query = {
    text: input.query,
    collections,
    ...(fallbacks.length === 0 ? { locale: input.locale } : { locales: chain }),
    limit: input.limit,
    minScore: input.minScore,
    ...(paths === null ? {} : { paths }),
  }
  const semantic = context.within === undefined ? (context.semantic ?? null) : null
  const asked = input.mode ?? 'hybrid'
  const mode = semantic === null ? 'fulltext' : asked
  const site = context.site.key
  let hits
  if (semantic === null || mode === 'fulltext') {
    hits = await context.store.searchEntries(site, query)
  } else if (mode === 'semantic') {
    hits = await semanticSearch(semantic, context.store, site, query)
  } else {
    const wide = { ...query, limit: Math.max(query.limit, SEMANTIC_TOP_K) }
    const [words, meaning] = await Promise.all([
      context.store.searchEntries(site, wide),
      semanticSearch(semantic, context.store, site, wide),
    ])
    hits = fuse([words, meaning], query.limit)
  }
  if (fallbacks.length > 0) hits = (await import('./fallbacks.ts')).firstOfEach(hits, chain)
  const passages = input.passages
    ? await Promise.all(hits.map((hit) => passageOf(context, hit, input.query)))
    : []
  return {
    outcome: 'ok',
    mode,
    results: hits.map((hit, place) => {
      const passage = passages[place]
      return {
        entry: forReaders(context, withFields(summaryFor(context, hit.entry), input.fields)),
        snippet: hit.snippet,
        score: hit.score,
        ...(passage === undefined ? {} : { passage }),
      }
    }),
  }
}

function wordsOf(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1)
}

function bestByWords(chunks: readonly Chunk[], query: string): Chunk | undefined {
  const asked = new Set(wordsOf(query))
  let best: { chunk: Chunk; found: number } | undefined
  for (const chunk of chunks) {
    const found = new Set(
      wordsOf(`${chunk.heading ?? ''} ${chunk.text}`).filter((word) => asked.has(word)),
    ).size
    if (
      best === undefined ||
      found > best.found ||
      (found === best.found && best.chunk.index === 0 && found > 0)
    ) {
      best = { chunk, found }
    }
  }
  return best?.chunk
}

async function passageOf(context: OperationContext, hit: SearchHit, query: string) {
  const found = await context.store.findEntryById(context.site.key, hit.entry.entry.id, 'published')
  if (found === null) return undefined
  const { entry, revision } = found
  const title = revision.frontmatter['title']
  const description = revision.frontmatter['description']
  const chunks = chunksOf({
    title: typeof title === 'string' ? title : '',
    ...(typeof description === 'string' ? { description } : {}),
    document: revision.document,
  })
  const chunk =
    (hit.piece === undefined ? undefined : chunks.find((piece) => piece.index === hit.piece)) ??
    bestByWords(chunks, query) ??
    chunks[0]
  const path = entryPath(collectionOfEntry(context.site, entry), entry.locale, entry.slugPath)
  const heading = chunk?.heading ?? null
  const text = chunk?.text ?? ''
  return {
    heading,
    text:
      heading !== null && text.startsWith(heading) ? text.slice(heading.length).trimStart() : text,
    url: path === null || context.site.url === null ? null : `${context.site.url}${path}`,
  }
}
