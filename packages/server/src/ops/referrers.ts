import {
  referenceTarget,
  type EntryLookup,
  type ResolvedCollection,
  type ResolvedSite,
  type Violation,
} from '@hollware/core'
import type { ChangesetEntryView } from '../ports.ts'
import { entrySummary, publishedSummary, verdictView } from './answers.ts'
import { judge, processStored } from './draft.ts'
import type { OperationContext } from './types.ts'

export interface Retiring {
  readonly id: string
  readonly collection: string
  readonly locale: string
  readonly slug: string
  readonly unpublished: boolean
}

const LINKS = new Set(['internal-links-resolve.missing', 'internal-links-resolve.unpublished'])

function breaks(
  violation: Violation,
  contracts: ResolvedCollection['contracts'],
  retiring: readonly Retiring[],
  locale: string,
): boolean {
  const { code = '', params = {} } = violation
  if (LINKS.has(code)) {
    return retiring.some(
      (entry) =>
        entry.unpublished &&
        params['entry'] === `${entry.collection}/${entry.locale}/${entry.slug}`,
    )
  }
  const contract = contracts.find(({ id }) => id === violation.contract)
  const target = contract === undefined ? null : referenceTarget(contract)
  const named = target ?? params['collection']
  const at = contract?.rule?.params['locale'] ?? locale
  return retiring.some(
    (entry) => named === entry.collection && at === entry.locale && params['slug'] === entry.slug,
  )
}

export type Referrer = Awaited<ReturnType<typeof brokenReferrers>>[number]

export async function brokenReferrers(
  context: OperationContext,
  retiring: readonly Retiring[],
  lookup: EntryLookup,
  untouched: ReadonlySet<string> = new Set(),
) {
  if (retiring.length === 0) return []
  const site = context.site.key
  const leaving = new Set(retiring.map((entry) => entry.id))
  const candidates = (
    await context.store.referrers(
      site,
      retiring.map((entry) => entry.slug),
    )
  ).filter(({ id }) => !leaving.has(id) && !untouched.has(id))
  if (candidates.length === 0) return []
  const markdown = new Map(candidates.map(({ id, markdown }) => [id, markdown]))
  const views = await context.store.findSummaries(site, [...markdown.keys()], 'published')
  const summary = (await import('./review-target.ts')).underReviewGrant(context)
    ? publishedSummary
    : entrySummary
  const found = await Promise.all(
    views.map(async (view) => {
      const collection = context.site.collections.get(view.entry.collection)
      const text = markdown.get(view.entry.id)
      if (collection === undefined || text === undefined) return null
      const processed = await processStored(context.site, collection, text)
      if (!processed.ok) return null
      const verdict = await judge(
        context,
        collection,
        {
          locale: view.entry.locale,
          slug: view.entry.slug,
          entryId: view.entry.id,
          slugPath: view.entry.slugPath,
        },
        processed.value,
        'publish',
        { changeset: null, entries: lookup },
      )
      const references = collection.contracts.some((contract) => referenceTarget(contract) !== null)
      const errors = verdict.errors.filter(
        (violation) =>
          (references && violation.contract === 'schema') ||
          breaks(violation, collection.contracts, retiring, view.entry.locale),
      )
      const warnings = verdict.warnings.filter((violation) =>
        breaks(violation, collection.contracts, retiring, view.entry.locale),
      )
      if (errors.length === 0 && warnings.length === 0) return null
      return {
        entry: summary(view),
        verdict: verdictView({ ...verdict, ok: errors.length === 0, errors, warnings }),
      }
    }),
  )
  return found.filter((referrer) => referrer !== null)
}

export function changesetReferrers(
  context: OperationContext,
  changeset: string,
  items: readonly ChangesetEntryView[],
) {
  const retiring = items.flatMap((item): Retiring[] => {
    const { id, collection, locale, slug } = item.entry
    if (item.born) return []
    const from = item.movedFrom
    if (item.unpublish) {
      return [{ id, collection, locale, slug: from?.slug ?? slug, unpublished: true }]
    }
    return from === null || from.slug === slug
      ? []
      : [{ id, collection, locale, slug: from.slug, unpublished: false }]
  })
  return brokenReferrers(
    context,
    retiring,
    context.store.lookup(context.site.key, changeset),
    new Set(items.map((item) => item.entry.id)),
  )
}

export async function slugReferrers(
  context: OperationContext,
  entry: Omit<Retiring, 'unpublished'>,
) {
  const lookup = context.store.lookup(context.site.key)
  const gone = (ref: { collection: string; locale: string; slug: string }) =>
    ref.collection === entry.collection && ref.locale === entry.locale && ref.slug === entry.slug
  const found = await brokenReferrers(context, [{ ...entry, unpublished: false }], {
    lookupMany: async (refs) =>
      (await lookup.lookupMany(refs)).map((facts, index) => {
        const ref = refs[index]
        return ref !== undefined && gone(ref) ? null : facts
      }),
    translations: (collection, group) => lookup.translations(collection, group),
  })
  return found.filter(({ verdict }) => !verdict.ok)
}

export function stableOf(site: ResolvedSite, family: string): string | undefined {
  return (
    site.families.get(family)?.aliases.get('stable') ??
    (site.collections.has(family) ? family : undefined)
  )
}

export async function stableReferrers(
  context: OperationContext,
  was: ResolvedSite,
  now: ResolvedSite,
  lookup: EntryLookup,
  untouched: ReadonlySet<string> = new Set(),
) {
  const site = context.site.key
  const retiring: Retiring[] = []
  for (const family of new Set([...was.families.keys(), ...now.families.keys()])) {
    const from = stableOf(was, family)
    const to = stableOf(now, family) ?? family
    if (from === undefined || from === to) continue
    let cursor: string | null = null
    do {
      const page: Awaited<ReturnType<typeof context.store.listEntries>> =
        await context.store.listEntries(site, {
          collection: from,
          view: 'published',
          limit: 100,
          ...(cursor === null ? {} : { cursor }),
        })
      const refs = page.entries.map(({ entry }) => ({
        collection: to,
        locale: entry.locale,
        slug: entry.slug,
      }))
      const found = await lookup.lookupMany(refs)
      refs.forEach((ref, index) => {
        const entry = page.entries[index]?.entry
        if (found[index]?.status !== 'published' && entry !== undefined) {
          retiring.push({ ...ref, id: '', unpublished: false })
        }
      })
      cursor = page.nextCursor
    } while (cursor !== null)
  }
  return brokenReferrers({ ...context, site: now }, retiring, lookup, untouched)
}
