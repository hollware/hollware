import { sha256Hex } from './digest.ts'
import {
  referencedSlugs,
  referenceTarget,
  type EntryLookup,
  type ResolvedCollection,
  type ResolvedSite,
  type Violation,
} from '@hollware/core'
import type { ChangesetEntryView, ContentStore, View } from '../ports.ts'
import { entrySummary, publishedSummary, verdictView } from './answers.ts'
import { fallbacksOf } from './collections.ts'
import { readable, servedIn } from './layout-breaks.ts'
import { asReader } from './readers.ts'
import { linkTarget, reached, routesOf } from './resolve.ts'
import type { OperationContext, Reading } from './types.ts'

type ReferenceField = Parameters<ContentStore['referencingIn']>[1][number]

export interface Retiring {
  readonly id: string
  readonly collection: string
  readonly locale: string
  readonly slug: string
  readonly unpublished: boolean
}

const PAGE = 20

const keyOf = (page: { collection: string; locale: string; slug: string }) =>
  `${page.collection}/${page.locale}/${page.slug}`

const OFF = ', which readers cannot open after this change.'

const FIX = 'Change it first.'

type Counts = (
  collection: ResolvedCollection,
  contract: ResolvedCollection['contracts'][number],
) => boolean

const every: Counts = () => true

type Found = Map<string, Violation[]>

type Linked = Awaited<ReturnType<ContentStore['linksIn']>>[number]

export type Referrer = Awaited<ReturnType<typeof referrersOf>>[number]

function add(found: Found, id: string, violations: readonly Violation[]): void {
  if (violations.length > 0) found.set(id, [...(found.get(id) ?? []), ...violations])
}

async function paged<Row extends { readonly id: string }>(
  read: (after: string) => Promise<readonly Row[]>,
  each: (row: Row) => Promise<void>,
): Promise<void> {
  let after = ''
  for (;;) {
    const page = await read(after)
    for (const row of page) await each(row)
    const last = page.at(-1)
    if (last === undefined || page.length < PAGE) return
    after = last.id
  }
}

async function heldLinks(context: Reading, collections: readonly string[]) {
  const routes = await sha256Hex(JSON.stringify(routesOf(context.site)))
  for (;;) {
    const read = await context.store.unlinked(context.site.key, collections, routes, PAGE)
    if (read.length === 0) return routes
    await context.store.recordLinks(
      context.site.key,
      routes,
      read.map(({ id, revision, pipeline, hrefs }) => ({
        id,
        revision,
        pipeline,
        links: hrefs.flatMap((href) => {
          const to = linkTarget(context.site, href)
          return to === undefined
            ? []
            : [{ target: keyOf(to.slug.includes('/') ? { ...to, slug: to.slugPath } : to), href }]
        }),
      })),
    )
  }
}

function readerIn<Context extends Reading>(context: Context, view: View): Context {
  return { ...asReader({ ...context, view: 'published' }), view }
}

function without(context: Reading, ids: ReadonlySet<string>): Reading {
  const store = context.store
  const shown = <Found extends { readonly entry: { readonly id: string } }>(found: Found | null) =>
    found !== null && ids.has(found.entry.id) ? null : found
  return {
    ...context,
    store: {
      ...store,
      findEntry: async (...args) => shown(await store.findEntry(...args)),
      findEntryById: async (...args) => shown(await store.findEntryById(...args)),
      listEntries: async (...args) => {
        const page = await store.listEntries(...args)
        return { ...page, entries: page.entries.filter(({ entry }) => !ids.has(entry.id)) }
      },
    },
  }
}

function planned(
  context: Reading,
  was: ResolvedSite,
  items: readonly ChangesetEntryView[],
): Reading {
  const store = context.store
  const promoted = new Map(
    [...context.site.families.keys()].flatMap((family) => {
      const from = stableOf(was, family)
      const to = stableOf(context.site, family)
      return from === undefined || to === undefined || from === to ? [] : [[to, from] as const]
    }),
  )
  const live = async (site: string, collection: string, locale: string, slugPath: string) => {
    const found = await store.findEntry(
      site,
      { collection, locale, slug: slugPath.split('/').at(-1) ?? '' },
      'published',
    )
    return found?.entry.slugPath === slugPath ? found.entry.id : null
  }
  return {
    ...context,
    store: {
      ...store,
      redirectOf: async (site, ref) => {
        for (const { entry, movedFrom, unpublish } of items) {
          if (
            movedFrom === null ||
            unpublish ||
            entry.collection !== ref.collection ||
            entry.locale !== ref.locale
          )
            continue
          if (movedFrom.slugPath === ref.slugPath) return { entryId: entry.id, exact: true }
          if (ref.slugPath.startsWith(`${movedFrom.slugPath}/`)) {
            const child = await live(site, ref.collection, ref.locale, ref.slugPath)
            if (child !== null) return { entryId: child, exact: true }
          }
        }
        const held = await store.redirectOf(site, ref)
        const from = promoted.get(ref.collection)
        if (held !== null || from === undefined) return held
        const old = await live(site, from, ref.locale, ref.slugPath)
        if (old === null) return null
        const [twin] = await store.alternatesOf(site, {
          collections: [ref.collection],
          locale: ref.locale,
          page: { entryId: old },
        })
        const to =
          twin === undefined ? null : await live(site, twin.collection, ref.locale, twin.slugPath)
        return { entryId: to ?? old, exact: true }
      },
    },
  }
}

function hrefsIn(node: unknown, found: string[] = []): string[] {
  if (!Array.isArray(node)) return found
  const [tag, props]: unknown[] = node
  const href: unknown =
    typeof props === 'object' && props !== null ? Reflect.get(props, 'href') : null
  if (tag === 'a' && typeof href === 'string') found.push(href)
  for (const child of node) hrefsIn(child, found)
  return found
}

function linksOf(collections: Iterable<ResolvedCollection>) {
  return new Map(
    [...collections].filter(readable).flatMap((collection) => {
      const contracts = collection.contracts.filter(
        ({ rule }) => rule?.name === 'internal-links-resolve',
      )
      return contracts.length === 0 ? [] : [[collection.name, contracts] as const]
    }),
  )
}

async function linkBreaks(
  context: OperationContext,
  linked: OperationContext,
  gone: readonly Retiring[],
  lookup: EntryLookup,
  skipped: ReadonlySet<string>,
  found: Found,
  view: View,
  items: readonly ChangesetEntryView[],
) {
  const linking = linksOf(context.site.collections.values())
  if (gone.length === 0 || linking.size === 0) return
  const published = asReader({ ...linked, view: 'published' })
  const routes = await heldLinks(published, [...linking.keys()])
  const ids = new Set(gone.map(({ id }) => id))
  const after = without(planned(readerIn(context, view), linked.site, items), ids)
  const keys = gone.flatMap(({ collection, locale, slug }) =>
    [
      locale,
      ...published.site.locales.filter((one) =>
        fallbacksOf(published, one, undefined).includes(locale),
      ),
    ].flatMap((at) => {
      const key = `${collection}/${at}/`
      return published.site.collections.get(collection)?.singleton
        ? [key + slug, key]
        : [key + slug]
    }),
  )
  await paged(
    (after) =>
      context.store.linksTo(context.site.key, {
        routes,
        keys,
        to: [...ids],
        after,
        limit: PAGE,
      }),
    async ({ id, collection, locale, hrefs }) => {
      const contracts = linking.get(collection)
      if (contracts === undefined || skipped.has(id) || !context.site.locales.includes(locale))
        return
      for (const href of new Set(hrefs)) {
        const at = await reached(published, href)
        if (at === null || !ids.has(at.id)) continue
        if ((await reached(after, href)) !== null) continue
        const { collection: named, locale: where, slug } = at.matched
        const lasting = published.site.collections.get(named)?.edition?.state !== 'deleted'
        const [facts = null, ...others] = await lookup.lookupMany(
          [where, ...fallbacksOf(published, where, undefined)].map((locale) => ({
            collection: named,
            locale,
            slug,
          })),
        )
        if (
          typeof view === 'string' &&
          lasting &&
          ((facts?.status === 'published' &&
            (!at.exact || facts.slugPath === at.matched.slugPath)) ||
            others.some((other) => other?.status === 'published'))
        )
          continue
        const entry = keyOf(at.matched)
        add(
          found,
          id,
          contracts.map((contract) => ({
            contract: contract.id,
            severity: contract.severity,
            path: '/body',
            message: `The link ${JSON.stringify(href)} reaches ${entry}${OFF}`,
            fix: FIX,
            code: `internal-links-resolve.${facts === null ? 'missing' : 'unpublished'}`,
            params: { href, entry, status: facts?.status ?? '' },
          })),
        )
      }
    },
  )
}

async function namedBreaks(
  collection: ResolvedCollection,
  locale: string,
  frontmatter: Readonly<Record<string, unknown>>,
  retiring: readonly Retiring[] | null,
  lookup: EntryLookup,
  counts: Counts,
  open: (collection: string, locale: string) => boolean = () => true,
): Promise<Violation[]> {
  const violations: Violation[] = []
  for (const contract of collection.contracts) {
    const target = referenceTarget(contract)
    const params = contract.rule?.params ?? {}
    const field = params['field']
    if (target === null || typeof field !== 'string' || !counts(collection, contract)) continue
    const named = params['locale']
    const at = typeof named === 'string' ? named : locale
    const value = frontmatter[field]
    const naming = referencedSlugs(value).flatMap((slug, index) =>
      retiring === null ||
      retiring.some(
        (entry) => entry.collection === target && entry.locale === at && entry.slug === slug,
      )
        ? [{ slug, index }]
        : [],
    )
    if (naming.length === 0) continue
    const facts = await lookup.lookupMany(
      naming.map(({ slug }) => ({ collection: target, locale: at, slug })),
    )
    const shown = typeof params['collection'] === 'string' ? params['collection'] : target
    naming.forEach(({ slug, index }, position) => {
      const entry = facts[position] ?? null
      if (entry?.status === 'published' && open(target, at)) return
      violations.push({
        contract: contract.id,
        severity: contract.severity,
        path: `/frontmatter/${field}${typeof value === 'string' ? '' : `/${index}`}`,
        message: `${JSON.stringify(field)} names ${at}/${slug} of ${JSON.stringify(shown)}${OFF}`,
        fix: FIX,
        code: entry === null ? 'reference.missing' : 'reference.unpublished',
        params:
          entry === null
            ? { field, slug, collection: shown, locale: at }
            : { field, slug, collection: shown },
      })
    })
  }
  return violations
}

function fieldsTo(site: ResolvedSite, targets: ReadonlySet<string>, counts: Counts) {
  return [...site.collections.values()]
    .filter(readable)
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
}

export function namingOf(context: OperationContext, entry: Omit<Retiring, 'unpublished'>) {
  return {
    fields: fieldsTo(
      context.site,
      new Set([entry.collection]),
      (_, contract) => contract.severity === 'error',
    ),
    keys: [keyOf(entry)],
    locales: context.site.locales,
  }
}

async function fieldBreaks(
  context: OperationContext,
  retiring: readonly Retiring[],
  lookup: EntryLookup,
  skipped: ReadonlySet<string>,
  counts: Counts,
  found: Found,
) {
  const fields = fieldsTo(
    context.site,
    new Set(retiring.map(({ collection }) => collection)),
    counts,
  )
  if (fields.length === 0) return
  const keys = retiring.map(keyOf)
  await paged(
    (after) => context.store.referencingIn(context.site.key, fields, keys, after, PAGE),
    async ({ id, collection, locale, frontmatter }) => {
      const at = context.site.collections.get(collection)
      if (at === undefined || skipped.has(id) || !context.site.locales.includes(locale)) return
      const read: Record<string, unknown> = JSON.parse(frontmatter)
      add(found, id, await namedBreaks(at, locale, read, retiring, lookup, counts))
    },
  )
}

async function referrersOf(context: OperationContext, found: Found) {
  if (found.size === 0) return []
  const views = await context.store.findSummaries(context.site.key, [...found.keys()], 'published')
  const summary = (await import('./review-target.ts')).underReviewGrant(context)
    ? publishedSummary
    : entrySummary
  return views.map((view) => {
    const violations = found.get(view.entry.id) ?? []
    const errors = violations.filter(({ severity }) => severity === 'error')
    const warnings = violations.filter(({ severity }) => severity !== 'error')
    return {
      entry: summary(view),
      verdict: verdictView({
        ok: errors.length === 0,
        phase: 'publish',
        errors,
        warnings,
        contractsHash: '',
      }),
    }
  })
}

export async function brokenReferrers(
  context: OperationContext,
  retiring: readonly Retiring[],
  lookup: EntryLookup,
  untouched: ReadonlySet<string> = new Set(),
  linked: OperationContext = context,
  view: View = 'published',
  items: readonly ChangesetEntryView[] = [],
) {
  const gone = retiring.filter((entry) => entry.unpublished)
  const skipped = new Set([...gone.map(({ id }) => id), ...untouched])
  const found: Found = new Map()
  await linkBreaks(context, linked, gone, lookup, skipped, found, view, items)
  if (retiring.length > 0) await fieldBreaks(context, retiring, lookup, skipped, every, found)
  return referrersOf(context, found)
}

export function changesetReferrers(
  context: OperationContext,
  changeset: string,
  items: readonly ChangesetEntryView[],
  linked: OperationContext,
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
    linked,
    { changeset },
    items,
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
  items: readonly ChangesetEntryView[] = [],
  view: View = 'published',
) {
  const untouched = new Set(items.map(({ entry }) => entry.id))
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
  const moves: Counts = (collection, contract) =>
    was.collections.get(collection.name)?.edition?.family !== contract.rule?.params['collection']
  const at = { ...context, site: now }
  const found: Found = new Map()
  if (retiring.length > 0) await fieldBreaks(at, retiring, lookup, untouched, moves, found)
  await openedBreaks(at, was, lookup, items, found, view)
  return referrersOf(at, found)
}

async function openedBreaks(
  context: Reading,
  was: ResolvedSite,
  lookup: EntryLookup,
  items: readonly ChangesetEntryView[],
  found: Found,
  view: View,
) {
  const opened = [...context.site.collections.values()].filter(
    (collection) =>
      readable(collection) &&
      was.collections.has(collection.name) &&
      servedIn(was, collection.name) === null,
  )
  const untouched = new Set(items.map(({ entry }) => entry.id))
  const kept = (locale: string) => context.site.locales.includes(locale)
  const reader = planned(readerIn(context, view), was, items)
  const open = (collection: string, locale: string) =>
    servedIn(reader.site, collection) !== null && reader.site.locales.includes(locale)
  for (const collection of opened) {
    let cursor: string | null = null
    do {
      const page: Awaited<ReturnType<typeof context.store.listEntries>> =
        await context.store.listEntries(context.site.key, {
          collection: collection.name,
          view,
          limit: 100,
          ...(cursor === null ? {} : { cursor }),
        })
      for (const { entry, revision } of page.entries) {
        if (!kept(entry.locale)) continue
        add(
          found,
          entry.id,
          await namedBreaks(
            collection,
            entry.locale,
            revision.frontmatter,
            null,
            lookup,
            every,
            open,
          ),
        )
      }
      cursor = page.nextCursor
    } while (cursor !== null)
  }
  const linking = linksOf(opened)
  if (linking.size === 0) return
  const collections = [...linking.keys()]
  const routes = await heldLinks(context, collections)
  const check = async ({ id, collection, locale, hrefs }: Linked) => {
    if (!kept(locale)) return
    for (const href of new Set(hrefs)) {
      const to = linkTarget(context.site, href)
      if (to === undefined || (await reached(reader, href)) !== null) continue
      const entry = keyOf(to)
      add(
        found,
        id,
        (linking.get(collection) ?? []).map((contract) => ({
          contract: contract.id,
          severity: contract.severity,
          path: '/body',
          message: `The link ${JSON.stringify(href)} reaches ${entry}${OFF}`,
          fix: FIX,
          code: 'internal-links-resolve.missing',
          params: { href, entry, status: '' },
        })),
      )
    }
  }
  await paged(
    (after) => context.store.linksIn(context.site.key, { routes, collections, after, limit: PAGE }),
    async (row) => (untouched.has(row.id) ? undefined : check(row)),
  )
  for (const { entry } of items) {
    if (!linking.has(entry.collection)) continue
    const staged = await context.store.findEntryById(context.site.key, entry.id, view)
    if (staged !== null) {
      await check({ ...entry, hrefs: hrefsIn(staged.revision.document.nodes) })
    }
  }
}

export async function openedBroken(context: Reading, was: ResolvedSite) {
  const found: Found = new Map()
  await openedBreaks(context, was, context.store.lookup(context.site.key), [], found, 'published')
  return [...found.values()].some((violations) =>
    violations.some(({ severity }) => severity === 'error'),
  )
}
