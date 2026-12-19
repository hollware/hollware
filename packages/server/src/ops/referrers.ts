import {
  referencedSlugs,
  referenceTarget,
  type EntryLookup,
  type ResolvedCollection,
  type ResolvedSite,
  type Violation,
} from '@hollware/core'
import type { ChangesetEntryView, ContentStore, EntrySummaryView } from '../ports.ts'

type ReferenceField = Parameters<ContentStore['referencingIn']>[1][number]
import { entrySummary, publishedSummary, verdictView } from './answers.ts'
import { judge, processStored } from './draft.ts'
import type { OperationContext } from './types.ts'

export interface Retiring {
  readonly id: string
  readonly collection: string
  readonly locale: string
  readonly slug: string
  readonly unpublished: boolean
  readonly aliases?: readonly string[]
}

const PAGE = 20

const LINKS = new Set(['internal-links-resolve.missing', 'internal-links-resolve.unpublished'])

type Contract = ResolvedCollection['contracts'][number]

type Counts = (collection: ResolvedCollection, contract: Contract) => boolean

const every: Counts = () => true

const served = ({ edition }: ResolvedCollection) => edition === null || edition.state === 'ready'

function breaks(
  violation: Violation,
  collection: ResolvedCollection,
  retiring: readonly Retiring[],
  locale: string,
  counts: Counts,
): boolean {
  const { code = '', params = {} } = violation
  if (LINKS.has(code)) {
    return retiring.some(
      (entry) =>
        entry.unpublished &&
        [
          `${entry.collection}/${entry.locale}/${entry.slug}`,
          `${entry.collection}/${entry.locale}/`,
          ...(entry.aliases ?? []),
        ].some((key) => params['entry'] === key),
    )
  }
  const contract = collection.contracts.find(({ id }) => id === violation.contract)
  if (contract !== undefined && !counts(collection, contract)) return false
  const target = contract === undefined ? null : referenceTarget(contract)
  const named = target ?? params['collection']
  const at = contract?.rule?.params['locale'] ?? locale
  return retiring.some(
    (entry) => named === entry.collection && at === entry.locale && params['slug'] === entry.slug,
  )
}

export type Referrer = NonNullable<Awaited<ReturnType<typeof judgeReferrer>>>

function names(
  collection: ResolvedCollection,
  frontmatter: Readonly<Record<string, unknown>>,
  retiring: readonly Retiring[],
  locale: string,
): boolean {
  return collection.contracts.some((contract) => {
    const target = referenceTarget(contract)
    const params = contract.rule?.params ?? {}
    const field = params['field']
    if (target === null || typeof field !== 'string') return false
    const at = params['locale'] ?? locale
    const slugs = referencedSlugs(frontmatter[field])
    return retiring.some(
      (entry) => entry.collection === target && entry.locale === at && slugs.includes(entry.slug),
    )
  })
}

async function judgeReferrer(
  context: OperationContext,
  view: EntrySummaryView,
  text: string,
  retiring: readonly Retiring[],
  lookup: EntryLookup,
  aimed: boolean,
  counts: Counts,
) {
  const collection = context.site.collections.get(view.entry.collection)
  if (collection === undefined) return null
  const processed = await processStored(context.site, collection, text)
  if (!processed.ok) return null
  const named = names(collection, processed.value.frontmatter, retiring, view.entry.locale)
  if (aimed && !named) return null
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
  const errors = verdict.errors.filter(
    (violation) =>
      (named && violation.contract === 'schema') ||
      breaks(violation, collection, retiring, view.entry.locale, counts),
  )
  const warnings = verdict.warnings.filter((violation) =>
    breaks(violation, collection, retiring, view.entry.locale, counts),
  )
  if (errors.length === 0 && warnings.length === 0) return null
  const summary = (await import('./review-target.ts')).underReviewGrant(context)
    ? publishedSummary
    : entrySummary
  return {
    entry: summary(view),
    verdict: verdictView({ ...verdict, ok: errors.length === 0, errors, warnings }),
  }
}

async function judgeReferrers(
  context: OperationContext,
  candidates: readonly { readonly id: string; readonly markdown: string }[],
  retiring: readonly Retiring[],
  lookup: EntryLookup,
  aimed: boolean,
  counts: Counts,
) {
  if (candidates.length === 0) return []
  const markdown = new Map(candidates.map(({ id, markdown }) => [id, markdown]))
  const views = await context.store.findSummaries(
    context.site.key,
    [...markdown.keys()],
    'published',
  )
  const found = await Promise.all(
    views.map((view) => {
      const text = markdown.get(view.entry.id)
      return text === undefined
        ? Promise.resolve(null)
        : judgeReferrer(context, view, text, retiring, lookup, aimed, counts)
    }),
  )
  return found.filter((referrer) => referrer !== null)
}

export async function brokenReferrers(
  context: OperationContext,
  retiring: readonly Retiring[],
  lookup: EntryLookup,
  untouched: ReadonlySet<string> = new Set(),
) {
  if (retiring.length === 0) return []
  const skipped = new Set([...retiring.map((entry) => entry.id), ...untouched])
  const linking = [...context.site.collections.values()]
    .filter(
      (collection) =>
        served(collection) &&
        collection.contracts.some(({ rule }) => rule?.name === 'internal-links-resolve'),
    )
    .map(({ name }) => name)
  const gone = retiring.filter((entry) => entry.unpublished)
  const moved =
    gone.length && linking.length
      ? await context.store.redirectsTo(
          context.site.key,
          gone.map((entry) => entry.id),
        )
      : []
  const aliases = moved.map((alias) => `${alias.collection}/${alias.locale}/${alias.fromSlug}`)
  const aliased = retiring.map((entry) => ({ ...entry, aliases }))
  const needles = [
    ...new Set([
      ...moved.map((alias) => alias.fromSlug),
      ...gone.flatMap((entry) => {
        const collection = context.site.collections.get(entry.collection)
        const route = collection?.singleton ? collection.routes[entry.locale] : undefined
        return route === undefined ? [entry.slug] : [entry.slug, route.replace(/(.)\/$/, '$1')]
      }),
    ]),
  ]
  return [
    ...(await scan(
      context,
      (after) =>
        needles.length && linking.length
          ? context.store.referrers(context.site.key, linking, needles, after, PAGE)
          : [],
      aliased,
      lookup,
      skipped,
      false,
      every,
    )),
    ...(await aimedReferrers(context, retiring, lookup, skipped, every)),
  ]
}

async function scan(
  context: OperationContext,
  read: (after: string) => ReturnType<OperationContext['store']['referrers']> | [],
  retiring: readonly Retiring[],
  lookup: EntryLookup,
  skipped: Set<string>,
  aimed: boolean,
  counts: Counts,
) {
  const found: Referrer[] = []
  let after = ''
  for (;;) {
    const page = await read(after)
    const candidates = page.filter(({ id }) => !skipped.has(id))
    for (const { id } of candidates) skipped.add(id)
    found.push(...(await judgeReferrers(context, candidates, retiring, lookup, aimed, counts)))
    const last = page.at(-1)
    if (last === undefined || page.length < PAGE) return found
    after = last.id
  }
}

async function aimedReferrers(
  context: OperationContext,
  retiring: readonly Retiring[],
  lookup: EntryLookup,
  skipped: Set<string>,
  counts: Counts,
) {
  const targets = new Set(retiring.map((entry) => entry.collection))
  const fields = [...context.site.collections.values()]
    .filter(served)
    .flatMap((collection) =>
      collection.contracts
        .filter(
          (contract) =>
            counts(collection, contract) && targets.has(referenceTarget(contract) ?? ''),
        )
        .map((contract): ReferenceField => [
          collection.name,
          contract.rule?.params['field'],
          referenceTarget(contract),
          contract.rule?.params['locale'],
        ]),
    )
  const keys = retiring.map((entry) => `${entry.collection}/${entry.locale}/${entry.slug}`)
  return scan(
    context,
    (after) =>
      fields.length ? context.store.referencingIn(context.site.key, fields, keys, after, PAGE) : [],
    retiring,
    lookup,
    skipped,
    true,
    counts,
  )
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
  if (retiring.length === 0) return []
  const moves: Counts = (collection, contract) =>
    was.collections.get(collection.name)?.edition?.family !== contract.rule?.params['collection']
  return aimedReferrers({ ...context, site: now }, retiring, lookup, new Set(untouched), moves)
}
