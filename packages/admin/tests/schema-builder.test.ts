import { describe, expect, it } from 'vite-plus/test'
import { en } from '../app/i18n/en.ts'

import {
  automaticChoices,
  automaticOf,
  bodyData,
  bodySettings,
  fieldsFromSchema,
  indexable,
  mergeChoices,
  newField,
  problemsOf,
  referable,
  schemaFromFields,
  type BuilderKind,
} from '../app/lib/schema-builder.ts'

const BLOG = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  properties: {
    title: { type: 'string', minLength: 1 },
    seoTitle: { type: 'string', minLength: 1, maxLength: 60 },
    description: { type: 'string', minLength: 1, maxLength: 160, description: 'The summary.' },
    date: { type: 'string', format: 'date', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    tags: {
      type: 'array',
      items: { type: 'string', minLength: 1 },
      minItems: 1,
      'x-hollware': { merge: 'union', index: true },
    },
    author: {
      type: 'string',
      'x-hollware': { localized: false, reference: { collection: 'authors', by: 'id' } },
    },
    section: { type: 'string', enum: ['start', 'guides'] },
    order: { type: 'integer', minimum: 0, maximum: 999 },
    cover: { type: 'string', pattern: '^asset:ast_[0-9a-f]{26}$' },
    meta: { type: 'object' },
  },
  required: ['title', 'description', 'date', 'tags'],
  additionalProperties: false,
}

describe('fieldsFromSchema', () => {
  it('reads each field with its kind, bounds, choices, description and whether it is required', () => {
    const { fields, rest } = fieldsFromSchema(BLOG)

    expect(
      fields.map((f) => [f.key, f.kind, f.required, f.min, f.max, f.options, f.description]),
    ).toEqual([
      ['title', 'text', true, 1, null, [], ''],
      ['seoTitle', 'text', false, 1, 60, [], ''],
      ['description', 'text', true, 1, 160, [], 'The summary.'],
      ['date', 'date', true, null, null, [], ''],
      ['tags', 'list', true, 1, null, [], ''],
      ['author', 'text', false, null, null, [], ''],
      ['section', 'choice', false, null, null, ['start', 'guides'], ''],
      ['order', 'integer', false, 0, 999, [], ''],
      ['cover', 'image', false, null, null, [], ''],
      ['meta', 'other', false, null, null, [], ''],
    ])
    expect(Object.fromEntries(fields.map((f) => [f.key, f.settings]))).toMatchObject({
      title: { merge: 'value', localized: true, index: false, reference: null },
      tags: { merge: 'union', localized: true, index: true, reference: null },
      author: {
        merge: 'value',
        localized: false,
        index: false,
        reference: { collection: 'authors', by: 'id' },
      },
    })
    expect(rest).toEqual({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      additionalProperties: false,
    })
  })
})

describe('schemaFromFields', () => {
  it('writes back the same schema when nothing changed', () => {
    expect(schemaFromFields(fieldsFromSchema(BLOG))).toEqual(BLOG)
  })

  it('writes what changed and keeps the rest of the field, and starts a field of another kind over', () => {
    const builder = fieldsFromSchema(BLOG)
    const [title, , , date, tags] = builder.fields
    if (title === undefined || date === undefined || tags === undefined)
      throw new Error('no fields')
    title.max = 70
    date.required = false
    tags.kind = 'text'
    builder.fields.push({ ...newField('subtitle', 'text'), required: true, max: 120 })
    builder.fields.push(newField('hero', 'image'))

    const schema = schemaFromFields(builder)

    expect(schema['properties']).toMatchObject({
      title: { type: 'string', minLength: 1, maxLength: 70 },
      date: { type: 'string', format: 'date', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      tags: { type: 'string', minLength: 1 },
      subtitle: { type: 'string', maxLength: 120 },
      hero: { type: 'string', pattern: '^asset:ast_[0-9a-f]{26}$' },
    })
    expect(Object(schema['properties'])['hero']).toEqual({
      type: 'string',
      pattern: '^asset:ast_[0-9a-f]{26}$',
    })
    expect(schema['required']).toEqual(['title', 'description', 'tags', 'subtitle'])
  })
})

describe('the settings of a field', () => {
  it('writes only what differs from the defaults, by slug unsaid, and drops x-hollware once all are back', () => {
    const builder = fieldsFromSchema(BLOG)
    const [title, , , , tags, author] = builder.fields
    if (title === undefined || tags === undefined || author === undefined)
      throw new Error('no fields')
    title.settings = {
      merge: 'latest',
      localized: true,
      index: true,
      reference: { collection: 'pages', by: 'slug' },
    }
    tags.settings = { merge: 'value', localized: true, index: false, reference: null }
    author.settings.merge = 'conflict'

    const properties = schemaFromFields(builder)['properties']

    expect(properties).toMatchObject({
      title: {
        type: 'string',
        minLength: 1,
        'x-hollware': { merge: 'latest', index: true, reference: { collection: 'pages' } },
      },
      author: {
        'x-hollware': {
          merge: 'conflict',
          localized: false,
          reference: { collection: 'authors', by: 'id' },
        },
      },
    })
    expect(Object(properties)['title']['x-hollware']).toEqual({
      merge: 'latest',
      index: true,
      reference: { collection: 'pages' },
    })
    expect(Object.keys(Object(properties)['tags'])).not.toContain('x-hollware')
  })

  it('keeps the settings of a field whose kind changes, for the server to judge', () => {
    const builder = fieldsFromSchema(BLOG)
    const tags = builder.fields[4]
    if (tags === undefined) throw new Error('no tags')
    tags.kind = 'other'

    expect(Object(schemaFromFields(builder)['properties'])['tags']).toEqual({
      'x-hollware': { merge: 'union', index: true },
    })
  })

  it('offers union to a list, or to a field that has it, an index to the kinds a site can filter by, and a reference to texts', () => {
    const kinds: BuilderKind[] = [
      'text',
      'date',
      'datetime',
      'choice',
      'list',
      'number',
      'integer',
      'switch',
      'image',
      'other',
    ]

    expect(kinds.filter(indexable)).toEqual([
      'text',
      'date',
      'datetime',
      'choice',
      'list',
      'number',
      'integer',
      'switch',
    ])
    expect(kinds.filter(referable)).toEqual(['text', 'list'])
    expect(mergeChoices('list', 'value')).toEqual(['value', 'union', 'latest', 'conflict'])
    expect(mergeChoices('text', 'latest')).toEqual(['value', 'latest', 'conflict'])
    expect(mergeChoices('text', 'union')).toEqual(['value', 'union', 'latest', 'conflict'])
  })
})

describe('the body of a collection', () => {
  it('reads level 2 and no heading when there is none, and stores nothing for them', () => {
    expect(bodySettings(null)).toEqual({ split: 2, required: [] })
    expect(bodySettings({ split: 3 })).toEqual({ split: 3, required: [] })
    expect(bodySettings({ required: ['Summary'] })).toEqual({ split: 2, required: ['Summary'] })
    expect(bodyData({ split: 2, required: [] })).toBeNull()
    expect(bodyData({ split: 1, required: [] })).toEqual({ split: 1 })
    expect(bodyData({ split: 2, required: ['Summary'] })).toEqual({
      split: 2,
      required: ['Summary'],
    })
  })
})

describe('problemsOf', () => {
  it('names a bad name, a repeated one, inverted bounds and an empty choice', () => {
    expect(
      problemsOf(
        [
          { ...newField('1st', 'text') },
          { ...newField('a', 'text'), min: 5, max: 2 },
          newField('a', 'choice'),
        ],
        en.collection.problems,
      ),
    ).toEqual([
      '"1st" is not a field name: letters, digits and _, not starting with a digit.',
      '"a": the least is more than the most.',
      '"a" is there twice.',
      '"a": a choice needs at least one value.',
    ])
  })
})

describe('the fields Hollware fills', () => {
  it('offers dates for a date and counts for a number, and keeps only what still fits', () => {
    const fields = [
      newField('date', 'date'),
      newField('updated', 'datetime'),
      newField('minutes', 'integer'),
      newField('title', 'text'),
    ]

    expect(fields.map((field) => automaticChoices(field.kind))).toEqual([
      ['firstPublished', 'lastModified'],
      ['firstPublished', 'lastModified'],
      ['readingTime', 'wordCount'],
      [],
    ])
    expect(
      automaticOf(fields, {
        date: 'firstPublished',
        updated: 'readingTime',
        minutes: 'wordCount',
        gone: 'lastModified',
      }),
    ).toEqual({ date: 'firstPublished', minutes: 'wordCount' })
  })
})
