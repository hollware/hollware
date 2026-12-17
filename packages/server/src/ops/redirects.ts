import {
  matchRoute,
  pathnameOf,
  type OperationByName,
  type ResolvedCollection,
} from '@hollware/core'
import type * as z from 'zod'
import type { ChangesetEntryView, StoredRedirect } from '../ports.ts'
import { hidden, listed } from './collections.ts'
import { cursorOf, parseCursor } from './asset-reads.ts'
import { requireOpen } from './changeset-open.ts'
import { entryPath } from './event.ts'
import { routesOf } from './resolve.ts'
import type { OperationContext, OperationHandler } from './types.ts'

type RedirectView = z.output<OperationByName<'list_redirects'>['output']>['redirects'][number]

export function redirectView(context: OperationContext, redirect: StoredRedirect): RedirectView {
  const path = (name: string, locale: string, slugPath: string) => {
    const collection = context.site.collections.get(name)
    return collection === undefined ? null : entryPath(collection, locale, slugPath)
  }
  return {
    collection: redirect.collection,
    locale: redirect.locale,
    from: redirect.from,
    to: redirect.to,
    fromPath: path(redirect.collection, redirect.locale, redirect.fromSlugPath),
    toPath: path(redirect.toCollection, redirect.toLocale, redirect.toSlugPath),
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
    toLocale: entry.locale,
    fromSlugPath: movedFrom.slugPath,
    toSlugPath: entry.slugPath,
    entryId: entry.id,
    createdAt: view.changedAt ?? '',
  }
}

function placesOf(context: OperationContext, asked: string | undefined) {
  const { collections, locales } = context.site
  const to = [...collections.values()].filter(({ name, edition }) =>
    name === asked ? !hidden(edition) : listed(context, edition),
  )
  const gone = [...collections.values()].filter(
    ({ edition }) => edition?.state === 'deleted' && edition.visibility === 'public',
  )
  const names = (some: readonly ResolvedCollection[]) => some.map(({ name }) => name)
  return { from: names([...to, ...gone]), to: names(to), locales }
}

function shows(
  context: OperationContext,
  redirect: StoredRedirect,
  routes: ReturnType<typeof routesOf>,
): boolean {
  const from = context.site.collections.get(redirect.collection)?.edition ?? null
  if (context.view === 'head') {
    const to = context.site.collections.get(redirect.toCollection)?.edition ?? null
    return (from?.state === 'deleted' || !hidden(from)) && !hidden(to)
  }
  const { fromPath, toPath } = redirectView(context, redirect)
  if (fromPath === null || toPath === null) return false
  const source = matchRoute(pathnameOf(fromPath), routes)
  const own =
    source?.collection === redirect.collection &&
    source.locale === redirect.locale &&
    source.slugPath === redirect.fromSlugPath
  return own && (from?.state === 'deleted' || redirect.served !== true)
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
    ...(context.view === 'head' ? {} : { within: placesOf(context, input.collection) }),
    limit: input.limit + 1,
    cursor: parseCursor(input.cursor),
    view: context.view,
  })
  const page = rows.slice(0, input.limit)
  const last = page.at(-1)
  const routes = routesOf(context.site)
  const shown: RedirectView[] = []
  for (const redirect of page) {
    if (shows(context, redirect, routes)) shown.push(redirectView(context, redirect))
  }
  return {
    outcome: 'ok',
    redirects: shown,
    nextCursor: rows.length > input.limit && last !== undefined ? cursorOf(last) : null,
  }
}
