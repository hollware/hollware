import type { ResolvedSite } from '@hollware/core'
import type {
  ChangesetEntryView,
  DefinitionWrite,
  EntryView,
  PlannedRedirect,
  StoredEntry,
  View,
} from '../ports.ts'
import type { PlannedPaths } from './move-plan.ts'
import type { Reading } from './types.ts'

type Row = Omit<PlannedRedirect, 'source'>

export interface PlannedMove {
  readonly collection: string
  readonly locale: string
  readonly slug: string | null
  readonly paths: Pick<PlannedPaths, 'redirects' | 'livePaths'>
}

export interface WritePlan {
  readonly arriving?: ReadonlyMap<string, EntryView>
  readonly direct?: { entry: StoredEntry; slug: string; slugPath: string }
  readonly was: ResolvedSite
  readonly site: ResolvedSite
  readonly view: View
  readonly items: readonly ChangesetEntryView[]
  readonly redirects: ReadonlyMap<string, Row>
  readonly dropped: ReadonlySet<string>
  readonly retargets: ReadonlyMap<string, string>
}

function moved(moves: readonly PlannedMove[]) {
  const redirects = new Map<string, Row>()
  const dropped = new Set<string>()
  const drop = (at: string, key: string, gone: (row: Row) => boolean) => {
    for (const [path, row] of redirects)
      if (path.startsWith(at) && gone(row)) redirects.delete(path)
    dropped.add(at + key)
  }
  for (const { collection, locale, slug, paths } of moves) {
    const at = `${collection}/${locale}/`
    if (slug !== null) drop(at, `slug:${slug}`, (row) => row.fromSlug === slug)
    for (const path of paths.livePaths) drop(at, `path:${path}`, (row) => row.fromPath === path)
    for (const { entryId, fromSlug, fromPath } of paths.redirects) {
      dropped.add(at + 'path:' + fromPath)
      redirects.set(at + fromPath, { collection, locale, fromSlug, fromPath, entryId })
    }
  }
  return { redirects, dropped }
}

export function movedPaths(moves: readonly PlannedMove[]) {
  const { redirects, dropped } = moved(moves)
  return {
    kept: [...redirects].map(([path, { entryId }]) => [path, entryId] as const),
    dropped: [...dropped],
  }
}

export function writePlan(input: {
  readonly was: ResolvedSite
  readonly site: ResolvedSite
  readonly view: View
  readonly items?: readonly ChangesetEntryView[]
  readonly moves?: readonly PlannedMove[]
  readonly definition?: DefinitionWrite | null
}): WritePlan {
  const { redirects, dropped } = moved(input.moves ?? [])
  for (const row of input.definition?.redirects ?? []) {
    redirects.set(`${row.collection}/${row.locale}/${row.fromPath}`, row)
  }
  return {
    was: input.was,
    site: input.site,
    view: input.view,
    items: input.items ?? [],
    redirects,
    dropped,
    retargets: new Map(input.definition?.retargets.map(({ from, to }) => [from, to])),
  }
}

export function plannedReading<Context extends Reading>(
  context: Context,
  plan: WritePlan,
): Context {
  const store = context.store
  const moved = (entryId: string) => plan.retargets.get(entryId) ?? entryId
  return {
    ...context,
    store: {
      ...store,
      linkedPages: (site, query) =>
        store.linkedPages(
          site,
          plan.arriving?.size ? { ...query, publishing: [...plan.arriving.keys()] } : query,
        ),
      listEntries: async (site, query) => {
        if (plan.arriving?.size && context.site.collections.get(query.collection)?.singleton) {
          for (const found of plan.arriving.values()) {
            if (found.entry.collection === query.collection && found.entry.locale === query.locale)
              return { entries: [found], nextCursor: null }
          }
        }
        return store.listEntries(site, query)
      },
      findEntryById: async (site, id, view) =>
        plan.arriving?.get(id) ?? store.findEntryById(site, id, view),
      findEntry: async (site, ref, view) => {
        if (plan.arriving?.size) {
          for (const found of plan.arriving.values()) {
            const { collection, locale, slug } = found.entry
            if (ref.collection === collection && ref.locale === locale && ref.slug === slug)
              return found
          }
        }
        const move = plan.direct
        if (move && ref.collection === move.entry.collection && ref.locale === move.entry.locale) {
          if (ref.slug === move.slug) {
            const live = await store.findEntryById(site, move.entry.id, view)
            return (
              live && {
                ...live,
                entry: { ...live.entry, slug: move.slug, slugPath: move.slugPath },
              }
            )
          }
          if (ref.slug === move.entry.slug) return null
        }
        return store.findEntry(site, ref, view)
      },
      redirectOf: async (site, ref) => {
        const at = `${ref.collection}/${ref.locale}/`
        const exact = plan.redirects.get(at + ref.slugPath)
        if (exact !== undefined) return { ...exact, entryId: moved(exact.entryId), exact: true }
        let held = await store.redirectOf(site, ref)
        if (held && plan.dropped.has(at + 'slug:' + held.fromSlug)) held = null
        else if (held && plan.dropped.has(at + 'path:' + held.fromPath)) {
          const prefix = at + 'path:'
          const excluding = [...plan.dropped]
            .filter((key) => key.startsWith(prefix))
            .map((key) => key.slice(prefix.length))
          held = await store.redirectOf(site, { ...ref, excluding })
          if (held && plan.dropped.has(at + 'slug:' + held.fromSlug)) held = null
        }
        const kept = held && { ...held, entryId: moved(held.entryId) }
        if (kept?.exact === true) return kept
        const loose = [...plan.redirects.values()].findLast(
          (row) =>
            row.collection === ref.collection &&
            row.locale === ref.locale &&
            row.fromSlug === ref.slug,
        )
        return loose === undefined
          ? kept
          : { ...loose, entryId: moved(loose.entryId), exact: false }
      },
    },
  }
}
