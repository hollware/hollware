import { defineEventHandler, getQuery, getRouterParam } from 'h3'
import { fallbackOf } from '../../entry-options.ts'
import { answer, forPage } from '../answer.ts'
import { useHollware } from '../reader.ts'

const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined)

export default defineEventHandler(async (event) => {
  const { site, reader } = useHollware(event)
  const query = getQuery(event)
  const [contentVersion, locale, tag, cursor, limit] = [
    'contentVersion',
    'locale',
    'tag',
    'cursor',
    'limit',
  ].map((key) => text(query[key]))
  const options = {
    ...(contentVersion === undefined ? {} : { contentVersion }),
    ...(locale === undefined ? {} : { locale }),
    ...(tag === undefined ? {} : { tag }),
    ...(cursor === undefined ? {} : { cursor }),
    ...(limit === undefined ? {} : { limit: Number(limit) }),
    ...fallbackOf(query['fallback']),
  }
  const page = await answer(event, () =>
    reader.listEntries(site, getRouterParam(event, 'collection') ?? '', options),
  )
  const entries = page.entries.map(forPage).flatMap((entry) => (entry === undefined ? [] : [entry]))
  return {
    outcome: page.outcome,
    ...(page.contentVersion === undefined ? {} : { contentVersion: page.contentVersion }),
    ...(page.locales === undefined ? {} : { locales: page.locales }),
    entries,
    nextCursor: page.nextCursor,
  }
})
