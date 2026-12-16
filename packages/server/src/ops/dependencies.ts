import {
  referencedSlugs,
  type DependencyConflict,
  type DependencyTarget,
  type EntryFacts,
  type MergeSection,
  type ProcessedMarkdown,
  type ResolvedCollection,
} from '@hollware/core'
import type { StoredEntry } from '../ports.ts'
import type { OperationContext } from './types.ts'

interface Named {
  readonly target: DependencyTarget
  readonly slugPath: string | null
  readonly section: string | null
  readonly field: string | null
  readonly id: string
}

interface ById {
  readonly id: string
  readonly entry: string
  readonly field: string
}

function referenceFields(collection: ResolvedCollection, locale: string) {
  const fields = Object.entries(collection.fields).flatMap(([field, meta]) =>
    meta.reference === null
      ? []
      : [{ field, collection: meta.reference.collection, locale, by: meta.reference.by }],
  )
  const contracts = collection.contracts.flatMap((contract) => {
    const params = contract.rule?.params ?? {}
    const [field, target] = [params['field'], params['collection']]
    if (typeof field !== 'string' || typeof target !== 'string') return []
    const at = typeof params['locale'] === 'string' ? params['locale'] : locale
    return [{ field, collection: target, locale: at, by: 'slug' as const }]
  })
  return [...fields, ...contracts]
}

function namedBy(
  collection: ResolvedCollection,
  entry: StoredEntry,
  frontmatter: Readonly<Record<string, unknown>>,
  sections: readonly MergeSection[],
  processed: ProcessedMarkdown,
): { readonly bySlug: Named[]; readonly byId: ById[] } {
  const bySlug: Named[] = []
  const byId: ById[] = []
  for (const link of processed.extracted.links) {
    const { target } = link
    if (target === undefined) continue
    bySlug.push({
      target: { collection: target.collection, locale: target.locale, slug: target.slug },
      slugPath: target.slugPath ?? null,
      section: sections.find((section) => section.markdown.includes(link.href))?.id ?? null,
      field: null,
      id: `link:${link.href}`,
    })
  }
  for (const reference of referenceFields(collection, entry.locale)) {
    for (const named of referencedSlugs(frontmatter[reference.field])) {
      if (reference.by === 'id') {
        byId.push({ id: `field:${reference.field}:${named}`, entry: named, field: reference.field })
        continue
      }
      bySlug.push({
        target: { collection: reference.collection, locale: reference.locale, slug: named },
        slugPath: null,
        section: null,
        field: reference.field,
        id: `field:${reference.field}:${named}`,
      })
    }
  }
  return { bySlug, byId }
}

async function wasUnpublished(context: OperationContext, id: string): Promise<boolean> {
  return (await context.store.lastPublication(context.site.key, id))?.action === 'unpublish'
}

async function slugConflict(
  context: OperationContext,
  named: Named,
  live: EntryFacts | null,
  candidate: EntryFacts | null,
): Promise<DependencyConflict | null> {
  const { target, slugPath } = named
  const conflict = (reason: DependencyConflict['reason'], path: string | null) => ({
    kind: 'dependency' as const,
    id: named.id,
    reason,
    target,
    section: named.section,
    field: named.field,
    path,
  })
  const resolved =
    candidate?.status === 'published' &&
    (slugPath === null || candidate.slugPath === undefined || candidate.slugPath === slugPath)
  if (resolved) return null
  if (live === null) {
    const redirect = await context.store.redirectOf(context.site.key, {
      ...target,
      slugPath: slugPath ?? target.slug,
    })
    if (redirect === null) return null
    const [moved] = await context.store.findSummaries(
      context.site.key,
      [redirect.entryId],
      'published',
    )
    return moved === undefined ? null : conflict('moved', moved.entry.slugPath)
  }
  if (live.status === 'published') {
    return slugPath !== null && live.slugPath !== slugPath
      ? conflict('moved', live.slugPath ?? null)
      : null
  }
  return (await wasUnpublished(context, live.id)) ? conflict('unpublished', null) : null
}

export async function dependenciesOf(
  context: OperationContext,
  input: {
    readonly changeset: string
    readonly collection: ResolvedCollection
    readonly entry: StoredEntry
    readonly frontmatter: Readonly<Record<string, unknown>>
    readonly sections: readonly MergeSection[]
    readonly processed: ProcessedMarkdown
  },
): Promise<DependencyConflict[]> {
  const site = context.site.key
  const { bySlug, byId } = namedBy(
    input.collection,
    input.entry,
    input.frontmatter,
    input.sections,
    input.processed,
  )
  const refs = bySlug.map((named) => named.target)
  const live = refs.length === 0 ? [] : await context.store.lookup(site).lookupMany(refs)
  const candidate =
    refs.length === 0 ? [] : await context.store.lookup(site, input.changeset).lookupMany(refs)
  const found = await Promise.all(
    bySlug.map((named, index) =>
      slugConflict(context, named, live[index] ?? null, candidate[index] ?? null),
    ),
  )
  const ids = byId.map((named) => named.entry)
  const published = new Set(
    (ids.length === 0
      ? []
      : await context.store.findSummaries(site, ids, { changeset: input.changeset })
    ).map((view) => view.entry.id),
  )
  const heads = new Map(
    (ids.length === 0 ? [] : await context.store.findSummaries(site, ids, 'head')).map((view) => [
      view.entry.id,
      view.entry,
    ]),
  )
  for (const named of byId) {
    const head = heads.get(named.entry)
    if (head === undefined || published.has(named.entry)) continue
    if (!(await wasUnpublished(context, named.entry))) continue
    found.push({
      kind: 'dependency',
      id: named.id,
      reason: 'unpublished',
      target: { collection: head.collection, locale: head.locale, slug: head.slug },
      section: null,
      field: named.field,
      path: null,
    })
  }
  const seen = new Set<string>()
  return found.filter((conflict): conflict is DependencyConflict => {
    if (conflict === null || seen.has(conflict.id)) return false
    seen.add(conflict.id)
    return true
  })
}
