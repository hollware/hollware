import type { GetEntryOptions } from '@hollware/client'

/**
 * What a page reads of an entry: its version of the content, some fields, some sections, or the
 * outline of its body.
 */
export type EntryReadOptions = Pick<
  GetEntryOptions,
  'contentVersion' | 'fields' | 'sections' | 'outline'
>

export function entryQuery(options: EntryReadOptions): Record<string, string> {
  return {
    ...(options.contentVersion === undefined ? {} : { contentVersion: options.contentVersion }),
    ...(options.fields === undefined ? {} : { fields: options.fields.join(',') }),
    ...(options.sections === undefined ? {} : { sections: options.sections.join(',') }),
    ...(options.outline === true ? { outline: 'true' } : {}),
  }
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
  }
}
