import { HollwareError, PREVIEW_QUERY_PARAM, type ResolvedSite } from '@hollware/core'
import { actorOf } from './actor.ts'
import { entryPath } from './event.ts'
import type { OperationHandler } from './types.ts'

export function pageUrlOf(
  site: ResolvedSite,
  entry: { readonly collection: string; readonly locale: string; readonly slugPath: string },
): string | null {
  const collection = site.collections.get(entry.collection)
  const path =
    collection === undefined
      ? null
      : (entryPath(collection, entry.locale, entry.slugPath) ?? (collection.singleton ? '/' : null))
  if (site.url === null || path === null) return null
  return `${site.url.replace(/\/+$/, '')}${path}`
}

export const previewEntry: OperationHandler<'preview_entry'> = async (input, context) => {
  const site = context.site.key
  const found = await context.store.findEntryById(site, input.id, 'head')
  if (found === null) return { outcome: 'not_found' }
  const page = pageUrlOf(context.site, found.entry)
  if (page === null) {
    throw new HollwareError(
      'invalid_input',
      context.site.url === null
        ? `The site ${site} has no url, so a preview has no page to open.`
        : `The entry ${input.id} has no page on the site: its collection has no route for it.`,
      context.site.url === null
        ? 'Give the site its url with update_site, then ask for the preview again.'
        : 'Give its collection a route with update_collection, or preview a ChangeSet of a page that shows it.',
    )
  }
  if (context.previews === undefined || context.previews === null) {
    throw new HollwareError(
      'unavailable',
      'This Hollware cannot make preview links: it has no HOLLWARE_SECRET of 32 characters or more.',
      'Set the Worker secret HOLLWARE_SECRET (`hollware deploy` makes one), then ask again.',
    )
  }
  const url = new URL(page)
  const minted = await context.previews.mint({
    site,
    target: { entry: found.entry.id },
    origin: url.origin,
    createdBy: actorOf(context).userId,
  })
  url.searchParams.set(PREVIEW_QUERY_PARAM, minted.ticket)
  return { outcome: 'ok', url: url.href, expiresAt: minted.expiresAt }
}
