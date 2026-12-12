import { createError, defineEventHandler, getQuery } from 'h3'
import { answer, forPage } from '../answer.ts'
import { useHollware } from '../reader.ts'

export default defineEventHandler(async (event) => {
  const { site, reader } = useHollware(event)
  const query = getQuery(event)['path']
  const path = typeof query === 'string' && query.startsWith('/') ? query : '/'
  const resolved = await answer(event, () => reader.resolvePath(site, path))
  if (resolved.outcome === 'redirect') return { outcome: 'redirect', path: resolved.path }
  if (resolved.outcome !== 'ok') {
    throw createError({ statusCode: 404, statusMessage: 'Not found in Hollware' })
  }
  const found = await answer(event, () =>
    reader.getEntry(site, resolved.collection, resolved.slug, resolved.locale, {
      formats: ['document'],
    }),
  )
  return { outcome: found.outcome, entry: forPage(found.entry), ancestors: found.ancestors ?? [] }
})
