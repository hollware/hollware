import { outOfReach, type Hollware } from './hollware.ts'
import { list, text, type Json } from './read.ts'

export const MAX_PAGES = 3

export async function entriesOf(
  hollware: Hollware,
  query: { readonly collection: string; readonly locale?: string; readonly status?: string },
  pages = MAX_PAGES,
): Promise<Json[]> {
  const entries: Json[] = []
  let cursor: string | null = null
  for (let page = 0; page < pages; page++) {
    const answer = await hollware.call('list_entries', {
      ...query,
      limit: 100,
      ...(cursor === null ? {} : { cursor }),
    })
    entries.push(...list(answer['entries']))
    cursor = text(answer['nextCursor'])
    if (cursor === null) break
  }
  return entries
}

export async function readableEntriesOf(
  hollware: Hollware,
  query: { readonly collection: string; readonly locale?: string; readonly status?: string },
  pages = MAX_PAGES,
): Promise<Json[] | null> {
  return entriesOf(hollware, query, pages).catch((error: unknown) => {
    if (outOfReach(error)) return null
    throw error
  })
}
