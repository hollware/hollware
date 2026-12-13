import { createHollware } from '@hollware/client'
import { defineEventHandler, getQuery, getRouterParam } from 'h3'
import { entryOptionsOf } from '../../entry-options.ts'
import { answer, forPageAnswer } from '../answer.ts'
import { useHollware } from '../reader.ts'

export default defineEventHandler(async (event) => {
  const { site, reader } = useHollware(event)
  const param = (name: string) => getRouterParam(event, name) ?? ''
  const found = await answer(event, async () => {
    const read = await createHollware({ site, reader }).getEntry(
      param('collection'),
      param('locale'),
      param('slug'),
      entryOptionsOf(getQuery(event)),
    )
    return read === undefined
      ? { outcome: 'not_found' as const }
      : { outcome: 'ok' as const, ...read }
  })
  return { outcome: found.outcome, ...forPageAnswer(found) }
})
