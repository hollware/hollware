import * as z from 'zod'
import { describe, expect, it } from 'vite-plus/test'

import type { ConfigProblem } from '../../src/config/config-error.ts'
import { BLOG, blogConfig, problemsOf } from './support.ts'

const withMeta = (field: z.ZodType, meta: unknown) =>
  blogConfig({ schema: z.object({ field: field.meta({ 'x-hollware': meta }) }) })

interface Case {
  readonly name: string
  readonly config: unknown
  readonly problems: readonly ConfigProblem[]
}

const cases: readonly Case[] = [
  {
    name: 'settings that are not an object',
    config: withMeta(z.string(), 3),
    problems: [
      {
        path: `${BLOG}.schema.properties.field.x-hollware`,
        message: 'is 3; it must be an object',
        fix: 'Declare it with .meta(hollware({ merge, localized, reference, index })), or remove it.',
      },
    ],
  },
  {
    name: 'a setting Hollware does not know',
    config: withMeta(z.string(), { automatic: true }),
    problems: [
      {
        path: `${BLOG}.schema.properties.field.x-hollware.automatic`,
        message: 'is not a field setting Hollware knows',
        fix: 'Declare it with .meta(hollware({ merge, localized, reference, index })), or remove it.',
      },
    ],
  },
  {
    name: 'an unknown merge rule',
    config: withMeta(z.string(), { merge: 'sometimes' }),
    problems: [
      {
        path: `${BLOG}.schema.properties.field.x-hollware.merge`,
        message: 'is "sometimes"; it must be a merge rule',
        fix: 'Set merge to "value", "union", "latest", "conflict".',
      },
    ],
  },
  {
    name: 'a union of a field that is no array',
    config: withMeta(z.string(), { merge: 'union' }),
    problems: [
      {
        path: `${BLOG}.schema.properties.field.x-hollware.merge`,
        message: 'is "union", but the field is not an array',
        fix: 'Use "union" on an array field, or another merge rule.',
      },
    ],
  },
  {
    name: 'a localized that is no boolean',
    config: withMeta(z.string(), { localized: 'yes' }),
    problems: [
      {
        path: `${BLOG}.schema.properties.field.x-hollware.localized`,
        message: 'is "yes"; it must be true or false',
        fix: 'Declare it with .meta(hollware({ merge, localized, reference, index })), or remove it.',
      },
    ],
  },
  {
    name: 'an index that is no boolean',
    config: withMeta(z.string(), { index: 'yes' }),
    problems: [
      {
        path: `${BLOG}.schema.properties.field.x-hollware.index`,
        message: 'is "yes"; it must be true or false',
        fix: 'Declare it with .meta(hollware({ merge, localized, reference, index })), or remove it.',
      },
    ],
  },
  {
    name: 'an index of an array of numbers',
    config: withMeta(z.array(z.number()), { index: true }),
    problems: [
      {
        path: `${BLOG}.schema.properties.field.x-hollware.index`,
        message:
          'indexes a field that is not a string, a date, a number, a boolean or an array of strings',
        fix: 'Index one of those, or remove index.',
      },
    ],
  },
  {
    name: 'a reference that is a string',
    config: withMeta(z.string(), { reference: 'tags' }),
    problems: [
      {
        path: `${BLOG}.schema.properties.field.x-hollware.reference`,
        message: 'is "tags"; it must be an object like { collection, by }',
        fix: 'Set reference to { collection: "authors", by: "slug" } or by: "id".',
      },
    ],
  },
  {
    name: 'a reference without a collection',
    config: withMeta(z.string(), { reference: {} }),
    problems: [
      {
        path: `${BLOG}.schema.properties.field.x-hollware.reference.collection`,
        message: 'is missing; it must be the name of a collection',
        fix: 'Set reference to { collection: "authors", by: "slug" } or by: "id".',
      },
    ],
  },
  {
    name: 'a reference by an unknown key',
    config: withMeta(z.string(), { reference: { collection: 'blog', by: 'uuid' } }),
    problems: [
      {
        path: `${BLOG}.schema.properties.field.x-hollware.reference.by`,
        message: 'is "uuid"; it must be "slug" or "id"',
        fix: 'Set reference to { collection: "authors", by: "slug" } or by: "id".',
      },
    ],
  },
  {
    name: 'a reference from a number',
    config: withMeta(z.number(), { reference: { collection: 'blog' } }),
    problems: [
      {
        path: `${BLOG}.schema.properties.field.x-hollware.reference`,
        message: 'points to entries, but the field is not a string or an array of strings',
        fix: 'Declare the field as z.string() or z.array(z.string()), or remove the reference.',
      },
    ],
  },
  {
    name: 'a reference from an array of numbers',
    config: withMeta(z.array(z.number()), { reference: { collection: 'blog' } }),
    problems: [
      {
        path: `${BLOG}.schema.properties.field.x-hollware.reference`,
        message: 'points to entries, but the field is not a string or an array of strings',
        fix: 'Declare the field as z.string() or z.array(z.string()), or remove the reference.',
      },
    ],
  },
  {
    name: 'a reference to a collection the site does not have',
    config: withMeta(z.string(), { reference: { collection: 'people' } }),
    problems: [
      {
        path: `${BLOG}.schema.properties.field.x-hollware.reference`,
        message: 'points to the collection "people", which the site does not have',
        fix: 'Point it to one of "blog".',
      },
    ],
  },
  {
    name: 'a body that is a number',
    config: blogConfig({ body: 3 }),
    problems: [
      {
        path: `${BLOG}.body`,
        message: 'is 3; it must be an object like { split, required }',
        fix: 'Set body to { split: 2, required: ["Summary"] }, or remove it.',
      },
    ],
  },
  {
    name: 'a split deeper than H6',
    config: blogConfig({ body: { split: 7 } }),
    problems: [
      {
        path: `${BLOG}.body.split`,
        message: 'is 7; it must be an integer from 1 to 6',
        fix: 'Set split to the deepest heading that starts a section, from 1 to 6.',
      },
    ],
  },
  {
    name: 'a split that is a fraction',
    config: blogConfig({ body: { split: 2.5 } }),
    problems: [
      {
        path: `${BLOG}.body.split`,
        message: 'is 2.5; it must be an integer from 1 to 6',
        fix: 'Set split to the deepest heading that starts a section, from 1 to 6.',
      },
    ],
  },
  {
    name: 'required headings that are a string',
    config: blogConfig({ body: { required: 'Summary' } }),
    problems: [
      {
        path: `${BLOG}.body.required`,
        message: 'is "Summary"; it must be an array of the headings every entry must have',
        fix: 'Set body to { split: 2, required: ["Summary"] }, or remove it.',
      },
    ],
  },
  {
    name: 'required headings that are empty or repeated',
    config: blogConfig({ body: { required: ['', 'Summary', ' Summary'] } }),
    problems: [
      {
        path: `${BLOG}.body.required[0]`,
        message: 'is ""; it must be the text of a heading',
        fix: 'Set body to { split: 2, required: ["Summary"] }, or remove it.',
      },
      {
        path: `${BLOG}.body.required[2]`,
        message: 'repeats the heading "Summary"',
        fix: 'List each heading once.',
      },
    ],
  },
]

describe('a config with problems in the settings of its fields or its body', () => {
  it.each(cases)('reports $name', ({ config, problems }) => {
    expect(problemsOf(config)).toEqual(problems)
  })
})
