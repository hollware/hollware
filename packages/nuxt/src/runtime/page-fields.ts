import type { EntryAnswer } from '@hollware/client'

const PUBLIC_FIELDS = [
  'id',
  'collection',
  'contentVersion',
  'locale',
  'slug',
  'parent',
  'slugPath',
  'path',
  'translationGroup',
  'frontmatter',
  'tags',
  'publishedAt',
  'updatedAt',
  'document',
  'images',
] as const

export function forPage(entry: unknown): Record<string, unknown> | undefined {
  if (typeof entry !== 'object' || entry === null) return undefined
  return Object.fromEntries(
    PUBLIC_FIELDS.filter((field) => field in entry).map((field) => [
      field,
      Reflect.get(entry, field),
    ]),
  )
}

export function forPageAnswer(answer: EntryAnswer): Record<string, unknown> {
  return {
    entry: answer.entry,
    ...(answer.sections === undefined ? {} : { sections: answer.sections }),
    ...(answer.blocks === undefined ? {} : { blocks: answer.blocks }),
    ...(answer.release === undefined ? {} : { release: answer.release }),
    ...(answer.schemaVersion === undefined ? {} : { schemaVersion: answer.schemaVersion }),
    ...(answer.alternates === undefined ? {} : { alternates: answer.alternates }),
    ...(answer.indexing === undefined ? {} : { indexing: answer.indexing }),
    ...(answer.fallbackFor === undefined ? {} : { fallbackFor: answer.fallbackFor }),
  }
}
