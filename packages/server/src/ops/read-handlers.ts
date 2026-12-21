import { describeSite } from './describe-site.ts'
import { getEntry } from './get-entry.ts'
import { getTranslations } from './get-translations.ts'
import { listEntries } from './list-entries.ts'
import type { Handlers } from './types.ts'

export type ReadHandlers = Pick<
  Handlers,
  'describe_site' | 'get_entry' | 'get_translations' | 'list_entries' | 'list_redirects' | 'search'
>

export const readHandlers: ReadHandlers = {
  describe_site: describeSite,
  get_entry: getEntry,
  get_translations: getTranslations,
  list_entries: listEntries,
  list_redirects: async (input, context) =>
    (await import('./redirects.ts')).listRedirects(input, context),
  search: async (input, context) => (await import('./search.ts')).search(input, context),
}
