import type { OperationByName } from '@hollware/core'
import type * as z from 'zod'
import type { ChangesetEntryView, StoredRedirect } from '../ports.ts'
import { cursorOf, parseCursor } from './asset-reads.ts'
import { requireOpen } from './changeset-open.ts'
import { entryPath } from './event.ts'
import type { OperationContext, OperationHandler } from './types.ts'

type RedirectView = z.output<OperationByName<'list_redirects'>['output']>['redirects'][number]

export function redirectView(context: OperationContext, redirect: StoredRedirect): RedirectView {
  const path = (name: string, slugPath: string) => {
    const collection = context.site.collections.get(name)
    return collection === undefined ? null : entryPath(collection, redirect.locale, slugPath)
  }
  return {
    collection: redirect.collection,
    locale: redirect.locale,
    from: redirect.from,
    to: redirect.to,
    fromPath: path(redirect.collection, redirect.fromSlugPath),
    toPath: path(redirect.toCollection, redirect.toSlugPath),
    entryId: redirect.entryId,
  }
}

export function plannedRedirect(view: ChangesetEntryView): StoredRedirect | null {
  const { entry, movedFrom } = view
  if (movedFrom === null || view.born || entry.publishedAt === null) return null
  if (movedFrom.slugPath === entry.slugPath) return null
  return {
    id: entry.id,
    collection: entry.collection,
    locale: entry.locale,
    from: movedFrom.slug,
    to: entry.slug,
    toCollection: entry.collection,
    fromSlugPath: movedFrom.slugPath,
    toSlugPath: entry.slugPath,
    entryId: entry.id,
    createdAt: view.changedAt ?? '',
  }
}

export const listRedirects: OperationHandler<'list_redirects'> = async (input, context) => {
  if (input.changeset !== undefined) {
    await requireOpen(context, input.changeset)
    const cursor = parseCursor(input.cursor)
    const planned = (await context.store.changesetItems(context.site.key, input.changeset))
      .map(plannedRedirect)
      .filter((redirect) => redirect !== null)
      .filter(
        (redirect) =>
          (input.collection === undefined || redirect.collection === input.collection) &&
          (input.locale === undefined || redirect.locale === input.locale) &&
          (cursor === null ||
            redirect.createdAt < cursor.createdAt ||
            (redirect.createdAt === cursor.createdAt && redirect.id < cursor.id)),
      )
    const page = planned.slice(0, input.limit)
    const last = page.at(-1)
    return {
      outcome: 'ok',
      redirects: page.map((redirect) => redirectView(context, redirect)),
      nextCursor: planned.length > input.limit && last !== undefined ? cursorOf(last) : null,
    }
  }
  const rows = await context.store.listRedirects(context.site.key, {
    ...(input.collection === undefined ? {} : { collection: input.collection }),
    ...(input.locale === undefined ? {} : { locale: input.locale }),
    limit: input.limit + 1,
    cursor: parseCursor(input.cursor),
  })
  const page = rows.slice(0, input.limit)
  const last = page.at(-1)
  const shown =
    context.site.families.size === 0
      ? page
      : page.filter((await import('./versions.ts')).redirectsIn(context))
  return {
    outcome: 'ok',
    redirects: shown.map((redirect) => redirectView(context, redirect)),
    nextCursor: rows.length > input.limit && last !== undefined ? cursorOf(last) : null,
  }
}
