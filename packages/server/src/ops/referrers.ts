import { sha256Hex } from './digest.ts'
import {
  COMARK_VERSION,
  contractsHash,
  PIPELINE_VERSION,
  referencedSlugs,
  referenceTarget,
  type EntryLookup,
  type ResolvedCollection,
  type ResolvedSite,
  type Violation,
} from '@hollware/core'
import type { ContentStore, StoredEntry, View } from '../ports.ts'
import { entrySummary, publishedSummary, verdictView } from './answers.ts'
import { fallbacksOf } from './collections.ts'
import { readable, servedIn } from './layout-breaks.ts'
import { processFor } from './markdown-for.ts'
import { asReader, wholeSite } from './readers.ts'
import { linkTarget, reached } from './reached.ts'
import { routesOf } from './resolve.ts'
import type { OperationContext, Reading } from './types.ts'
import { plannedReading, writePlan, type PlannedMove, type WritePlan } from './write-plan.ts'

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

export function linkKey(site: ResolvedSite, parser = `${PIPELINE_VERSION} ${COMARK_VERSION}`) {
  const routes = routesOf(site)
  return sha256Hex(
    JSON.stringify(
      site.families.size
        ? [routes, parser, 'links:2', routesOf(wholeSite(site))]
        : [routes, parser],
    ),
  )
}

async function heldLinks(context: Reading, collections: readonly string[]) {
  const routes = await linkKey(context.site)
  const site = wholeSite(context.site)
  let after = ''
  for (;;) {
    const read = await context.store.unlinked(context.site.key, collections, routes, PAGE, after)
    const last = read.at(-1)
    if (!last) return routes
    after = last.id
    const parsed = await Promise.all(
      read.map(async ({ collection, markdown, hrefs }) => {
        const at = context.site.collections.get(collection)
        if (markdown === null || at === undefined) return hrefs
        const again = await processFor(context.site, at, markdown)
        return again.ok ? [...hrefs, ...hrefsIn(again.value.document.nodes)] : hrefs
      }),
    )
    await context.store.recordLinks(
      context.site.key,
      routes,
      read.map(({ id, collection, revision, pipeline }, index) => ({
        id,
        revision,
        pipeline,
        links: [...new Set(parsed[index])].flatMap((href) => {
          const to = linkTarget(context.site, href)
          const links =
            to === undefined
              ? []
              : [{ target: keyOf(to.slug.includes('/') ? { ...to, slug: to.slugPath } : to), href }]
          const family = site.collections.get(collection)?.edition?.family
          if (family) {
            const raw = linkTarget(site, href)
            if (
              raw &&
              raw.collection !== collection &&
              site.collections.get(raw.collection)?.edition?.family === family
            )
              links.push({ target: '@' + collection, href }, { target: '@' + raw.collection, href })
          }
          return links
        }),
      })),
    )
  }
}

async function settled(
  context: Reading,
  collections: readonly string[],
  found: Found,
  pass: (routes: string, into: Found) => Promise<void>,
) {
  for (;;) {
    const routes = await heldLinks(context, collections)
    const into: Found = new Map()
    await pass(routes, into)
    if ((await context.store.unlinked(context.site.key, collections, routes, 1)).length > 0)
      continue
    for (const [id, violations] of into) add(found, id, violations)
    return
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
      linkedPages: (site, query) =>
        store.linkedPages(site, ids.size ? { ...query, retiring: [...ids] } : query),
      findEntry: async (...args) => shown(await store.findEntry(...args)),
      findEntryById: async (...args) => shown(await store.findEntryById(...args)),
      listEntries: async (...args) => {
        const page = await store.listEntries(...args)
        return { ...page, entries: page.entries.filter(({ entry }) => !ids.has(entry.id)) }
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

async function rendered(context: Reading, name: string, hrefs: readonly string[]) {
  const collection = context.site.collections.get(name)
  const links = new Set(hrefs)
  if (collection?.edition?.default !== false) return new Map<string, string>()
  const { versionHrefs } = await import('./alternates.ts')
  return versionHrefs(context, collection, links)
}

async function linkBreaks(
  context: OperationContext,
  plan: WritePlan,
  retiring: readonly Retiring[],
  lookup: EntryLookup,
  skipped: ReadonlySet<string>,
  found: Found,
) {
  const linking = linksOf(context.site.collections.values())
  const gone = retiring.filter((entry) => entry.unpublished)
  if ((gone.length === 0 && plan.dropped.size === 0) || linking.size === 0) return
  if (
    plan.direct &&
    context.site.localeFallbacks.size === 0 &&
    !context.site.collections.get(plan.direct.entry.collection)?.edition
  ) {
    const { collection, locale } = plan.direct.entry
    if (
      (
        await context.store.listRedirects(context.site.key, {
          collection,
          locale,
          view: 'published',
          cursor: null,
          limit: 1,
        })
      ).length === 0
    )
      return
  }
  const { view } = plan
  const published = asReader({ ...context, site: plan.was, view: 'published' })
  const ids = new Set(gone.map(({ id }) => id))
  const after = without(plannedReading(readerIn(context, view), plan), ids)
  const keys = [
    ...retiring,
    ...[...plan.redirects.values()].flatMap(({ collection, locale, fromSlug, fromPath }) => [
      { collection, locale, slug: fromSlug },
      { collection, locale, slug: fromPath },
    ]),
  ].flatMap(({ collection, locale, slug }) =>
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
  const retired = new Set(gone.map(keyOf))
  const affected = new Set(retiring.map(({ collection }) => collection))
  for (const key of plan.dropped) affected.add(key.slice(0, key.indexOf('/')))
  for (const collection of affected) {
    if (plan.was.collections.get(collection)?.edition) keys.push('@' + collection)
  }
  await settled(published, [...linking.keys()], found, (routes, into) =>
    paged(
      (after) =>
        context.store.linksTo(context.site.key, {
          routes,
          keys,
          to: [...ids],
          dropped: [...plan.dropped],
          after,
          limit: PAGE,
        }),
      async ({ id, collection, locale, hrefs }) => {
        const contracts = linking.get(collection)
        if (contracts === undefined || skipped.has(id) || !context.site.locales.includes(locale))
          return
        const rewritten = await rendered(published, collection, hrefs)
        const candidate = typeof view === 'object' ? await rendered(after, collection, hrefs) : null
        for (const original of new Set(hrefs)) {
          const href = rewritten.get(original) ?? original
          const at = await reached(published, href)
          if (at === null) continue
          const source = href === original ? undefined : linkTarget(wholeSite(plan.was), original)
          const losesSource =
            source &&
            (retired.has(keyOf(source)) ||
              plan.dropped.has(`${source.collection}/${source.locale}/path:${source.slugPath}`))
          if (!losesSource && !ids.has(at.id) && plan.dropped.size === 0) continue
          const next = candidate
            ? (candidate.get(original) ?? original)
            : losesSource || ids.has(at.id)
              ? original
              : href
          if ((await reached(after, next)) !== null) continue
          const lasting =
            published.site.collections.get(at.matched.collection)?.edition?.state !== 'deleted'
          const reaching = losesSource
            ? source
            : lasting
              ? at.matched
              : (gone.find(({ id }) => id === at.id) ?? at.matched)
          const { collection: named, locale: where, slug } = reaching
          const [facts = null, ...others] = await lookup.lookupMany(
            [where, ...fallbacksOf(published, where, undefined)].map((locale) => ({
              collection: named,
              locale,
              slug,
            })),
          )
          if (
            next === href &&
            !losesSource &&
            plan.dropped.size === 0 &&
            typeof view === 'string' &&
            lasting &&
            ((facts?.status === 'published' &&
              (!at.exact || facts.slugPath === at.matched.slugPath)) ||
              others.some((other) => other?.status === 'published'))
          )
            continue
          const entry = keyOf(reaching)
          add(
            into,
            id,
            contracts.map((contract) => ({
              contract: contract.id,
              severity: contract.severity,
              path: '/body',
              message: `The link ${JSON.stringify(next)} reaches ${entry}${OFF}`,
              fix: FIX,
              code: `internal-links-resolve.${facts === null ? 'missing' : 'unpublished'}`,
              params: { href: next, entry, status: facts?.status ?? '' },
            })),
          )
        }
      },
    ),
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

async function referrersOf(
  context: OperationContext,
  found: Found,
  view: View = 'published',
  arriving?: WritePlan['arriving'],
) {
  if (found.size === 0) return []
  const keys = [...found.keys()].filter((id) => !arriving?.has(id))
  const views = [
    ...(keys.length ? await context.store.findSummaries(context.site.key, keys, view) : []),
    ...[...(arriving?.values() ?? [])].filter(({ entry }) => found.has(entry.id)),
  ]
  const summary = (await import('./review-target.ts')).underReviewGrant(context)
    ? publishedSummary
    : entrySummary
  const hashes = new Map<string, Promise<string>>()
  const hashOf = (name: string) => {
    const collection = context.site.collections.get(name)
    if (collection === undefined) return ''
    const held = hashes.get(name) ?? contractsHash(collection, 'publish')
    hashes.set(name, held)
    return held
  }
  return Promise.all(
    views.map(async (view) => {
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
          contractsHash: await hashOf(view.entry.collection),
        }),
      }
    }),
  )
}

export async function brokenReferrers(
  context: OperationContext,
  retiring: readonly Retiring[],
  lookup: EntryLookup,
  untouched: ReadonlySet<string> = new Set(),
  plan: WritePlan = unwritten(context.site, context.site),
) {
  const gone = retiring.filter((entry) => entry.unpublished)
  const skipped = new Set([...gone.map(({ id }) => id), ...untouched])
  const found: Found = new Map()
  await linkBreaks(context, plan, retiring, lookup, skipped, found)
  if (retiring.length > 0) await fieldBreaks(context, retiring, lookup, skipped, every, found)
  if (
    plan.was === plan.site &&
    context.site.families.size &&
    (plan.items.length || plan.arriving?.size)
  ) {
    await openedBreaks(context, plan, lookup, found, new Set(gone.map(({ id }) => id)))
  }
  return referrersOf(context, found, plan.view, plan.arriving)
}

export function unwritten(was: ResolvedSite, site: ResolvedSite): WritePlan {
  return writePlan({ was, site, view: 'published' })
}

export function openedIn(was: ResolvedSite, now: ResolvedSite): ResolvedCollection[] {
  return [...now.collections.values()].filter((collection) => {
    const before = servedIn(was, collection.name)
    return (
      readable(collection) &&
      (before === null || before.edition?.default !== collection.edition?.default)
    )
  })
}

export function changesetReferrers(context: OperationContext, changeset: string, plan: WritePlan) {
  const { items } = plan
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
    plan,
  )
}

export async function slugReferrers(
  context: OperationContext,
  entry: StoredEntry,
  slug: string,
  slugPath: string,
  paths: PlannedMove['paths'],
) {
  const renamed = slug !== entry.slug
  const plan = writePlan({
    was: context.site,
    site: context.site,
    view: 'published',
    moves: [
      { collection: entry.collection, locale: entry.locale, slug: renamed ? slug : null, paths },
    ],
  })
  const lookup = context.store.lookup(context.site.key)
  const gone = (ref: { collection: string; locale: string; slug: string }) =>
    ref.collection === entry.collection && ref.locale === entry.locale && ref.slug === entry.slug
  const found = await brokenReferrers(
    context,
    renamed && entry.status === 'published' ? [{ ...entry, unpublished: false }] : [],
    {
      lookupMany: async (refs) =>
        (await lookup.lookupMany(refs)).map((facts, index) => {
          const ref = refs[index]
          return ref !== undefined && gone(ref) ? null : facts
        }),
      translations: (collection, group) => lookup.translations(collection, group),
    },
    new Set(),
    { ...plan, direct: { entry, slug, slugPath } },
  )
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
  plan: WritePlan,
  lookup: EntryLookup,
) {
  const { was, site: now, items } = plan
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
  await openedBreaks(at, plan, lookup, found)
  return referrersOf(at, found, plan.view)
}

async function openedBreaks(
  context: Reading,
  plan: WritePlan,
  lookup: EntryLookup,
  found: Found,
  gone: ReadonlySet<string> = new Set(),
) {
  const { items, view } = plan
  const opened = openedIn(plan.was, context.site)
  const untouched = new Set(items.map(({ entry }) => entry.id))
  const kept = (locale: string) => context.site.locales.includes(locale)
  const reader = without(plannedReading(readerIn(context, view), plan), gone)
  const open = (collection: string, locale: string) =>
    servedIn(reader.site, collection) !== null && reader.site.locales.includes(locale)
  for (const collection of opened) {
    if (servedIn(plan.was, collection.name) !== null) continue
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
  const moved = [...new Set([...plan.was.families.keys(), ...context.site.families.keys()])].some(
    (family) => stableOf(plan.was, family) !== stableOf(context.site, family),
  )
  const linking = linksOf(context.site.collections.values())
  if (linking.size === 0) return
  const collections = moved
    ? [...linking.keys()]
    : opened.map(({ name }) => name).filter((name) => linking.has(name))
  const check = async ({ id, collection, locale, hrefs }: Linked, into: Found) => {
    if (!kept(locale)) return
    const rewritten = await rendered(reader, collection, hrefs)
    const before =
      servedIn(plan.was, collection) === null || untouched.has(id) || plan.arriving?.has(id)
        ? null
        : readerIn({ ...context, site: plan.was }, 'published')
    const prior = before && (await rendered(before, collection, hrefs))
    for (const original of new Set(hrefs)) {
      const href = rewritten.get(original) ?? original
      const to = linkTarget(context.site, href)
      if (to === undefined || (await reached(reader, href)) !== null) continue
      if (before && !(await reached(before, prior?.get(original) ?? original))) continue
      const entry = keyOf(to)
      add(
        into,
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
  if (collections.length)
    await settled(context, collections, found, (routes, into) =>
      paged(
        (after) =>
          context.store.linksIn(context.site.key, { routes, collections, after, limit: PAGE }),
        async (row) => (untouched.has(row.id) ? undefined : check(row, into)),
      ),
    )
  for (const { entry } of [
    ...items.filter((item) => !item.unpublish),
    ...(plan.arriving?.values() ?? []),
  ]) {
    if (
      !linking.has(entry.collection) ||
      (!collections.includes(entry.collection) &&
        !context.site.collections.get(entry.collection)?.edition)
    )
      continue
    const staged =
      plan.arriving?.get(entry.id) ??
      (await context.store.findEntryById(context.site.key, entry.id, view))
    if (staged !== null) {
      await check({ ...entry, hrefs: hrefsIn(staged.revision.document.nodes) }, found)
    }
  }
}

export async function openedBroken(context: Reading, was: ResolvedSite) {
  const found: Found = new Map()
  await openedBreaks(
    context,
    unwritten(was, context.site),
    context.store.lookup(context.site.key),
    found,
  )
  return [...found.values()].some((violations) =>
    violations.some(({ severity }) => severity === 'error'),
  )
}
