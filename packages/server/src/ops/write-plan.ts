import type { ResolvedSite } from '@hollware/core'
import type { ChangesetEntryView, DefinitionWrite, PlannedRedirect, View } from '../ports.ts'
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
  readonly was: ResolvedSite
  readonly site: ResolvedSite
  readonly view: View
  readonly items: readonly ChangesetEntryView[]
  readonly redirects: ReadonlyMap<string, Row>
  readonly dropped: ReadonlySet<string>
  readonly retargets: ReadonlyMap<string, string>
}

export function movedPaths(moves: readonly PlannedMove[]) {
  return {
    kept: moves.flatMap(({ collection, locale, paths }) =>
      paths.redirects.map(
        ({ fromPath, entryId }) => [`${collection}/${locale}/${fromPath}`, entryId] as const,
      ),
    ),
    dropped: moves.flatMap(({ collection, locale, slug, paths }) => [
      ...(slug === null ? [] : [`${collection}/${locale}/slug:${slug}`]),
      ...paths.livePaths.map((path) => `${collection}/${locale}/path:${path}`),
    ]),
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
  const redirects = new Map<string, Row>()
  const dropped = new Set<string>()
  const drop = (at: string, key: string, gone: (row: Row) => boolean) => {
    for (const [path, row] of redirects)
      if (path.startsWith(at) && gone(row)) redirects.delete(path)
    dropped.add(at + key)
  }
  const put = (row: Row) => redirects.set(`${row.collection}/${row.locale}/${row.fromPath}`, row)
  for (const { collection, locale, slug, paths } of input.moves ?? []) {
    const at = `${collection}/${locale}/`
    if (slug !== null) drop(at, `slug:${slug}`, (row) => row.fromSlug === slug)
    for (const path of paths.livePaths) drop(at, `path:${path}`, (row) => row.fromPath === path)
    for (const { entryId, fromSlug, fromPath } of paths.redirects) {
      put({ collection, locale, fromSlug, fromPath, entryId })
    }
  }
  for (const row of input.definition?.redirects ?? []) put(row)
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
      redirectOf: async (site, ref) => {
        const at = `${ref.collection}/${ref.locale}/`
        const exact = plan.redirects.get(at + ref.slugPath)
        if (exact !== undefined) return { ...exact, entryId: moved(exact.entryId), exact: true }
        const held = await store.redirectOf(site, ref)
        const kept =
          held === null ||
          plan.dropped.has(`${at}path:${held.fromPath}`) ||
          plan.dropped.has(`${at}slug:${held.fromSlug}`)
            ? null
            : { ...held, entryId: moved(held.entryId) }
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
