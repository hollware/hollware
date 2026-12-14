import { createHollware } from '@hollware/client'
import { defineEventHandler, getQuery } from 'h3'
import { entryOptionsOf } from '../../entry-options.ts'
import { answer, forPageAnswer } from '../answer.ts'
import { useHollware } from '../reader.ts'

export default defineEventHandler(async (event) => {
  const { site, reader } = useHollware(event)
  const query = getQuery(event)
  const path =
    typeof query['path'] === 'string' && query['path'].startsWith('/') ? query['path'] : '/'
  const page = await answer(event, () =>
    createHollware({ site, reader }).getPage(path, entryOptionsOf(query)),
  )
  if (page.outcome === 'redirect') {
    return {
      outcome: 'redirect',
      path: page.path,
      ...(page.permanent === false ? { permanent: false } : {}),
    }
  }
  return { outcome: page.outcome, ...forPageAnswer(page), ancestors: page.ancestors ?? [] }
})
