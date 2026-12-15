import { defineEventHandler, getQuery, getRouterParam } from 'h3'
import { fallbackOf } from '../../entry-options.ts'
import { answer } from '../answer.ts'
import { useHollware } from '../reader.ts'

export default defineEventHandler((event) => {
  const { site, reader } = useHollware(event)
  const query = getQuery(event)
  const text = (key: string) => {
    const value = query[key]
    return typeof value === 'string' && value !== '' ? { [key]: value } : {}
  }
  return answer(event, () =>
    reader.getNavigation(site, getRouterParam(event, 'collection') ?? '', {
      ...text('contentVersion'),
      ...text('locale'),
      ...fallbackOf(query['fallback']),
    }),
  )
})
