import type { GetEntryOptions } from '@hollware/client'

/**
 * What a page reads of an entry: its version of the content, some fields, some sections, or the
 * outline of its body, the ids of its blocks, and whether a locale without it falls back to another.
 */
export type EntryReadOptions = Pick<
  GetEntryOptions,
  'contentVersion' | 'fields' | 'sections' | 'outline' | 'blocks' | 'fallback'
>

export function entryQuery(options: EntryReadOptions): Record<string, string> {
  return {
    ...(options.contentVersion === undefined ? {} : { contentVersion: options.contentVersion }),
    ...(options.fields === undefined ? {} : { fields: options.fields.join(',') }),
    ...(options.sections === undefined ? {} : { sections: options.sections.join(',') }),
    ...(options.outline === true ? { outline: 'true' } : {}),
    ...(options.blocks === true ? { blocks: 'true' } : {}),
    ...(options.fallback === undefined ? {} : { fallback: String(options.fallback) }),
  }
}

export function fallbackOf(value: unknown): { readonly fallback?: boolean } {
  return value === 'true' || value === 'false' ? { fallback: value === 'true' } : {}
}

function listOf(value: unknown): string[] | undefined {
  return typeof value === 'string' ? value.split(',').filter((item) => item !== '') : undefined
}

export function entryOptionsOf(query: Readonly<Record<string, unknown>>): EntryReadOptions {
  const fields = listOf(query['fields'])
  const sections = listOf(query['sections'])
  const contentVersion = query['contentVersion']
  return {
    ...(typeof contentVersion === 'string' && contentVersion !== '' ? { contentVersion } : {}),
    ...(fields === undefined ? {} : { fields }),
    ...(sections === undefined ? {} : { sections }),
    ...(query['outline'] === 'true' ? { outline: true } : {}),
    ...(query['blocks'] === 'true' ? { blocks: true } : {}),
    ...fallbackOf(query['fallback']),
  }
}
