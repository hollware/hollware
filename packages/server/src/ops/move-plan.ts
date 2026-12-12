import type { ResolvedCollection, ResolvedSite } from '@hollware/core'
import type { OutboxEvent, StoredEntry } from '../ports.ts'
import { eventFor } from './event.ts'

export interface PlannedPaths {
  readonly subtree: { readonly from: string; readonly to: string } | null
  readonly events: readonly { readonly entryId: string; readonly event: OutboxEvent }[]
  readonly redirects: readonly {
    readonly entryId: string
    readonly fromSlug: string
    readonly fromPath: string
  }[]
  readonly livePaths: readonly string[]
}

export function plannedPaths(input: {
  readonly site: ResolvedSite
  readonly collection: ResolvedCollection
  readonly entry: StoredEntry
  readonly slug: string
  readonly slugPath: string
  readonly descendants: readonly StoredEntry[]
  readonly at: string
}): PlannedPaths {
  const { entry, slug, slugPath } = input
  const pathChanged = slugPath !== entry.slugPath
  const live = input.descendants.filter((child) => child.deletedAt === null)
  const moved = [
    { before: entry, after: { ...entry, slug, slugPath } },
    ...live.map((child) => ({
      before: child,
      after: { ...child, slugPath: `${slugPath}${child.slugPath.slice(entry.slugPath.length)}` },
    })),
  ]
  return {
    subtree:
      pathChanged && input.descendants.length > 0 ? { from: entry.slugPath, to: slugPath } : null,
    events: moved
      .filter(
        ({ before }) => before.status === 'published' && (before.id === entry.id || pathChanged),
      )
      .map(({ after }) => ({
        entryId: after.id,
        event: eventFor({
          kind: 'entry.published',
          site: input.site,
          collection: input.collection,
          entry: {
            id: after.id,
            collection: after.collection,
            locale: after.locale,
            slug: after.slug,
            translationGroup: after.translationGroup,
          },
          slugPath: after.slugPath,
          at: input.at,
        }),
      })),
    redirects: pathChanged
      ? moved
          .filter(({ before }) => before.publishedAt !== null)
          .map(({ before }) => ({
            entryId: before.id,
            fromSlug: before.slug,
            fromPath: before.slugPath,
          }))
      : [],
    livePaths: moved.map(({ after }) => after.slugPath),
  }
}
