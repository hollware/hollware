import * as z from 'zod'
import { describe, expect, it } from 'vite-plus/test'

import { collectionSchemaVersion, hollware } from '../../src/config/fields.ts'
import { resolveConfig } from '../../src/config/resolve.ts'
import { configWith, siteOf } from './support.ts'

const posts = z.object({
  title: z.string().meta(hollware({ merge: 'latest', localized: false, index: true })),
  tags: z.array(z.string()).meta(hollware({ merge: 'union', reference: { collection: 'tags' } })),
  author: z.string().meta(hollware({ reference: { collection: 'authors', by: 'id' } })),
  readingTime: z.number().optional(),
})

function collectionsOf(config: Record<string, unknown>) {
  return siteOf(resolveConfig(configWith(config)), 'demo').collections
}

const COLLECTIONS = {
  collections: {
    blog: {
      schema: posts,
      routes: { es: '/blog/:slug/', en: '/en/blog/:slug/' },
      automatic: { readingTime: 'readingTime' },
      body: { split: 3, required: [' Summary ', 'Sources'] },
    },
    tags: {
      schema: z.object({ title: z.string() }),
      routes: { es: '/t/:slug/', en: '/en/t/:slug/' },
    },
    authors: {
      schema: z.object({ name: z.string() }),
      routes: { es: '/a/:slug/', en: '/en/a/:slug/' },
    },
  },
}

describe('the settings of each field', () => {
  it('come from x-hollware in the JSON Schema of the collection, with the automatic fields marked', () => {
    const blog = collectionsOf(COLLECTIONS).get('blog')
    expect(blog?.fields).toStrictEqual({
      title: {
        merge: 'latest',
        localized: false,
        reference: null,
        index: 'string',
        automatic: false,
      },
      tags: {
        merge: 'union',
        localized: true,
        reference: { collection: 'tags', by: 'slug' },
        index: false,
        automatic: false,
      },
      author: {
        merge: 'value',
        localized: true,
        reference: { collection: 'authors', by: 'id' },
        index: false,
        automatic: false,
      },
      readingTime: {
        merge: 'value',
        localized: true,
        reference: null,
        index: false,
        automatic: true,
      },
    })
    expect(blog?.body).toStrictEqual({ split: 3, required: ['Summary', 'Sources'] })
  })

  it('index each field as what where compares it as', () => {
    const indexed = (schema: z.ZodType) =>
      collectionsOf({
        collections: {
          blog: {
            schema: z.object({ field: schema.meta(hollware({ index: true })) }),
            routes: { es: '/b/:slug/', en: '/en/b/:slug/' },
          },
        },
      }).get('blog')?.fields['field']?.index

    expect([
      indexed(z.string()),
      indexed(z.iso.date()),
      indexed(z.iso.datetime()),
      indexed(z.number().int()),
      indexed(z.number()),
      indexed(z.boolean()),
      indexed(z.array(z.string())),
      indexed(z.string().nullable()),
    ]).toEqual(['string', 'date', 'date', 'number', 'number', 'boolean', 'strings', 'string'])
  })

  it('is what hollware() puts in .meta() under x-hollware', () => {
    expect(hollware({ merge: 'conflict' })).toStrictEqual({ 'x-hollware': { merge: 'conflict' } })
  })
})

describe('collectionSchemaVersion', () => {
  it('is the SHA-256 of the canonical JSON of the schema, the fields and the body', async () => {
    const collections = collectionsOf({
      collections: {
        blog: {
          schema: z.object({ title: z.string() }),
          routes: { es: '/b/:slug/', en: '/en/b/:slug/' },
        },
      },
    })
    const blog = collections.get('blog')
    if (blog === undefined) throw new Error('no blog')
    expect(await collectionSchemaVersion(blog)).toBe(
      'b6df46beb2c32753bb953908068090a5cb15a6fdeac5432dc131514b19c7ba17',
    )
  })

  it('changes with a setting of a field, and with the split of the body', async () => {
    const versionOf = async (title: z.ZodType, body?: object) => {
      const blog = collectionsOf({
        collections: {
          blog: {
            schema: z.object({ title }),
            routes: { es: '/b/:slug/', en: '/en/b/:slug/' },
            body,
          },
        },
      }).get('blog')
      if (blog === undefined) throw new Error('no blog')
      return collectionSchemaVersion(blog)
    }
    const plain = await versionOf(z.string())
    expect(await versionOf(z.string())).toBe(plain)
    expect(await versionOf(z.string().meta(hollware({ merge: 'latest' })))).not.toBe(plain)
    expect(await versionOf(z.string(), { split: 3 })).not.toBe(plain)
  })
})
