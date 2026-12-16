import * as z from 'zod'
import {
  changesetId,
  collectionName,
  contentVersion,
  entry,
  entryId,
  entryStatus,
  entrySummary,
  format,
  frontmatterFields,
  locale,
  searchMode,
  sectionId,
  servedVersion,
  siteDescription,
  slug,
} from './schemas.ts'
import { defineOperation } from './types.ts'

export const entryLayout = z
  .object({
    recipe: z.string(),
    revision: z.number().int(),
    nodes: z.array(
      z.object({
        id: z.string(),
        depth: z.number().int(),
        kind: z
          .string()
          .describe('stack, grid, heading, text, image, link, button, spacer or slot.'),
        props: z.record(z.string(), z.union([z.string(), z.number()])),
        text: z.string().optional(),
        href: z.string().optional(),
        external: z.boolean().optional(),
        image: z
          .object({
            src: z.string(),
            alt: z.string(),
            width: z.number().nullable().optional(),
            height: z.number().nullable().optional(),
            srcset: z.string().nullable().optional(),
          })
          .optional(),
        slot: z
          .object({
            name: z.string().nullable(),
            section: z.string().nullable(),
            nodes: z.tuple([z.number().int(), z.number().int()]).nullable(),
            html: z.string().optional(),
          })
          .optional(),
      }),
    ),
    unresolved: z.array(
      z.object({
        node: z.string(),
        reason: z.enum(['missing', 'type', 'unsafe', 'long', 'section', 'ambiguous']),
      }),
    ),
    tags: z.array(z.string()),
  })
  .nullable()

export const redirect = z.object({
  collection: z.string(),
  contentVersion: servedVersion,
  locale: z.string(),
  from: z.string().describe('The slug the entry had: its old path is answered with a 301.'),
  to: z.string().describe('The slug the entry has now.'),
  fromPath: z
    .string()
    .nullable()
    .describe('The old path on the site, from the route of the collection.'),
  toPath: z.string().nullable().describe('The path now.'),
  entryId,
})

export const describeSite = defineOperation({
  name: 'describe_site',
  title: 'Describe the site',
  description:
    'Describes the site: its locales, the contracts every collection is checked against, and for each collection the JSON Schema of the frontmatter, the components the body may use, its own contracts and the style guides. Read it before writing; with collection, only that collection is described.',
  input: z.strictObject({
    collection: collectionName
      .optional()
      .describe('Describe this collection only, instead of every collection of the site.'),
    contentVersion,
  }),
  output: z.object({ outcome: z.enum(['ok']), site: siteDescription }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false } },
})

const value = z.union([z.string(), z.number(), z.boolean()])
const bound = z.union([z.string(), z.number()])

const fieldFilter = z
  .strictObject({
    eq: value.optional(),
    ne: value.optional(),
    in: z.array(value).min(1).max(100).optional(),
    lt: bound.optional(),
    lte: bound.optional(),
    gt: bound.optional(),
    gte: bound.optional(),
    contains: z.string().optional().describe('An array of strings that holds this one.'),
    exists: z.boolean().optional(),
  })
  .refine((filter) => Object.keys(filter).length > 0, 'Give at least one operator.')

const entryOrder = z.strictObject({
  field: z.string().min(1),
  direction: z.enum(['asc', 'desc']).default('asc'),
})

/** The operators of `where` on one indexed field: an entry matches when every one holds. */
export type FieldFilter = z.input<typeof fieldFilter>

/** An indexed field to order published entries by, ascending when no direction is given. */
export type EntryOrder = z.input<typeof entryOrder>

export const listEntries = defineOperation({
  name: 'list_entries',
  title: 'List entries',
  description:
    'Lists the entries of a collection, newest first, filtered by locale, tag or status. Pass the nextCursor of an answer as cursor to get the next page. Entries in the trash are left out, unless trashed asks for them. With published, the entries as the site publishes them, which where filters and orderBy orders by their indexed fields.',
  input: z.strictObject({
    collection: collectionName,
    contentVersion,
    locale: locale.optional(),
    tag: z.string().min(1).optional(),
    status: entryStatus.optional(),
    trashed: z
      .boolean()
      .optional()
      .describe(
        'true to list the entries in the trash, last trashed first, instead of the others.',
      ),
    changedSince: z.iso
      .datetime({ offset: true })
      .optional()
      .describe(
        'Only the entries changed at or after this time, as an ISO 8601 date and time: a new revision, a publication, an unpublication, a move or the trash each change an entry. Give the latest updatedAt you read to list what changed since, in the same order.',
      ),
    limit: z.number().int().min(1).max(100).default(20),
    cursor: z.string().min(1).optional(),
    fields: frontmatterFields,
    published: z
      .boolean()
      .optional()
      .describe(
        'true to list what the site publishes, each entry as it is live, instead of the drafts.',
      ),
    where: z
      .record(z.string().min(1), fieldFilter)
      .refine((where) => Object.keys(where).length <= 5, 'Filter by five fields at most.')
      .optional()
      .describe(
        'Only the published entries whose indexed fields match, every condition at once: { "price": { "gte": 10 }, "tags": { "contains": "edge" } }. describe_site marks the indexed fields with x-hollware index.',
      ),
    orderBy: entryOrder
      .optional()
      .describe('Order the published entries by an indexed field, leaving out those without it.'),
    fallback: z
      .boolean()
      .optional()
      .describe(
        'true to list, after the entries of locale, those of the locales it falls back to (localeFallbacks of describe_site), each left out when an earlier locale has its translation. Off over MCP, on for sites.',
      ),
  }),
  output: z.object({
    outcome: z.enum(['ok']),
    contentVersion: servedVersion.describe('The version listed, when the collection has versions.'),
    locales: z
      .array(z.string())
      .optional()
      .describe(
        'The locales listed, locale first and then those it falls back to, when it falls back.',
      ),
    entries: z.array(entrySummary),
    nextCursor: z.string().nullable().describe('The cursor of the next page, or null.'),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false } },
})

export const search = defineOperation({
  name: 'search',
  title: 'Search entries',
  description:
    'Searches the published entries of the site, best match first. Full text finds the entries that hold every word of query, in their title, tags and text; semantic finds them by meaning, in any language; hybrid merges both. Narrow it to a collection or a locale. Drafts are not searched: read them with list_entries.',
  input: z.strictObject({
    query: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe('The words to find, or a question; punctuation is ignored by full text.'),
    collection: collectionName.optional(),
    contentVersion,
    locale: locale.optional(),
    limit: z.number().int().min(1).max(50).default(10),
    mode: searchMode
      .optional()
      .describe(
        'fulltext, semantic or hybrid; hybrid when not given. Semantic and hybrid need the semantic search of the deployment: without it the search is full text, and mode in the answer says so.',
      ),
    passages: z
      .boolean()
      .default(false)
      .describe(
        'Also answer, for each result, the passage that matched: the whole section of the entry, with its heading, and the URL of the entry. What a model reads to answer with the content and cite it (retrieval-augmented generation).',
      ),
    minScore: z
      .number()
      .min(0)
      .max(1)
      .optional()
      .describe(
        'Leave out what matches by meaning less than this (0 to 1), so a question nothing answers finds nothing. Full text matches are kept.',
      ),
    fields: frontmatterFields,
    fallback: z
      .boolean()
      .optional()
      .describe(
        'true to search, with locale, the locales it falls back to as well, keeping of an entry and its translations the one of the earliest locale. Off over MCP, on for sites.',
      ),
  }),
  output: z.object({
    outcome: z.enum(['ok']),
    mode: searchMode.describe('How the search was made.'),
    results: z.array(
      z.object({
        entry: entrySummary,
        snippet: z
          .string()
          .describe(
            'The words around the match, the words found between [ and ]; for a match by meaning, the start of the closest part.',
          ),
        score: z.number().describe('How well it matches: higher is better.'),
        passage: z
          .object({
            heading: z
              .string()
              .nullable()
              .describe('The heading of the section, or null for the opening of the entry.'),
            text: z.string().describe('The text of the section, as a reader reads it.'),
            url: z
              .string()
              .nullable()
              .describe(
                'The URL of the entry on the site, when the site has a url; null otherwise.',
              ),
          })
          .optional()
          .describe('With passages: the section of the entry that matched.'),
      }),
    ),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false } },
})

export const getEntry = defineOperation({
  name: 'get_entry',
  title: 'Get an entry',
  description:
    'Gets an entry by collection, locale and slug, with its latest revision: the Markdown, the frontmatter, the verdict of its contracts and its last publication.',
  input: z.strictObject({
    collection: collectionName,
    contentVersion,
    locale,
    slug,
    formats: z
      .array(format)
      .min(1)
      .default(['markdown'])
      .describe('What to return of the revision: markdown, the Comark document, or html.'),
    published: z
      .boolean()
      .default(false)
      .describe(
        'Read the revision that is live instead of the latest one: not_found when the entry is not published.',
      ),
    related: z
      .boolean()
      .default(false)
      .describe(
        'Also return the published entries closest to this one by meaning, in its collection and locale, closest first. Needs the semantic search of the deployment; empty without it.',
      ),
    references: z
      .boolean()
      .default(false)
      .describe(
        'Also return the published entries that the fields of a reference rule name (an author, a series, an event), by field, in the order the field names them.',
      ),
    changeset: changesetId
      .optional()
      .describe(
        'Read the entry as an open ChangeSet has it: its revision there and its version there, or an entry born in it. Without it, the site as it is.',
      ),
    fields: z
      .array(z.string().min(1))
      .min(1)
      .max(50)
      .optional()
      .describe(
        'Answer only these fields of the frontmatter, and of fieldHashes; markdown is then the body alone. Every field when not given.',
      ),
    sections: z
      .array(sectionId)
      .min(1)
      .max(50)
      .optional()
      .describe(
        'Answer only these sections of the body, by the ids that outline gave: markdown, the document and html hold them alone, in the order of the body, and markdown has no frontmatter. An id the revision does not have answers unknown_section with the ids it has.',
      ),
    outline: z
      .boolean()
      .default(false)
      .describe(
        'Answer the sections of the body (id, heading, level, anchor and hash) and no body. Read it first to change or read one section of a long entry.',
      ),
    layout: z
      .boolean()
      .default(false)
      .describe(
        'Also answer layout: the recipe of the entry, as set_layout selects it, each node with what it binds; a slot names the nodes of the document it shows. null when its collection has no layout.',
      ),
    blocks: z
      .boolean()
      .optional()
      .describe(
        'Also answer blocks: each block of the body, in order, with the id Hollware keeps for it across revisions, its type, the block and slot it is in, and the path of its node in the document.',
      ),
    fallback: z
      .boolean()
      .optional()
      .describe(
        'true to read, when locale has no entry of slug, the entry of slug in the first of the locales it falls back to (localeFallbacks of describe_site) that has one, in the same collection. Off over MCP, on for sites.',
      ),
  }),
  output: z.object({
    outcome: z.enum(['ok', 'not_found']),
    entry: entry.optional(),
    fallbackFor: z
      .string()
      .optional()
      .describe(
        'The locale asked for, when it has no such entry and entry is of a locale it falls back to.',
      ),
    indexing: z.enum(['index', 'noindex']).optional(),
    alternates: z
      .array(
        z.object({
          contentVersion: z.string(),
          label: z.string(),
          path: z.string().nullable(),
          url: z.string().nullable(),
        }),
      )
      .optional()
      .describe('The page in the other public versions.'),
    release: z
      .string()
      .nullable()
      .optional()
      .describe(
        'In a read of what is published: the release the site publishes now, or null before its first activation.',
      ),
    ancestors: z
      .array(
        z.object({
          slug: z.string(),
          title: z.string().describe("Its frontmatter's title, or its slug when it has none."),
          path: z.string().nullable().describe('Its public path, or null without a route.'),
        }),
      )
      .optional()
      .describe(
        'In a nested collection, the ancestors of the entry from the root down, for breadcrumbs.',
      ),
    related: z.array(entrySummary).optional().describe('When related was asked for.'),
    references: z
      .record(z.string(), z.array(entrySummary))
      .optional()
      .describe(
        'When references was asked for: for each field of a reference rule, the published entries it names; one that is not published is left out.',
      ),
    blocks: z
      .array(
        z.object({
          id: z.string().describe('Its id, kept while it stays the same block.'),
          name: z.string().describe('Its block type.'),
          parent: z.string().nullable().describe('The id of the block it is in; null in the body.'),
          slot: z
            .string()
            .nullable()
            .describe('The slot of that block, default outside any #slot; null in the body.'),
          path: z
            .array(z.number().int())
            .describe('The indexes that lead to its node from the nodes of the document.'),
          hash: z.string().describe('The SHA-256 of its type, props and content.'),
        }),
      )
      .optional()
      .describe('When blocks was asked for: the blocks of the body, in order.'),
    layout: entryLayout
      .optional()
      .describe(
        'When layout was asked for: the recipe of the entry resolved for it, each node in order with its depth; the nodes whose bind finds nothing it may show are left out with their subtree, in unresolved.',
      ),
    layoutFallback: z
      .object({
        asked: z.string().describe('The recipe the entry names, or the default it gets.'),
        used: z
          .string()
          .nullable()
          .describe('The default recipe laid out in its place; null: no layout.'),
      })
      .optional()
      .describe(
        'When layout was asked for and the recipe of the entry cannot lay it out: what the read gave in its place.',
      ),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false }, not_found: { isError: true } },
})

export const getTranslations = defineOperation({
  name: 'get_translations',
  title: 'Get the translations of an entry',
  description:
    'Gets the entries of a translation group of a collection, one per locale. The group is the value of the field that describe_site names as translationGroupField.',
  input: z.strictObject({
    collection: collectionName,
    contentVersion,
    translationGroup: z.string().min(1),
  }),
  output: z.object({
    outcome: z.enum(['ok', 'not_found']),
    entries: z.array(entrySummary).optional(),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false }, not_found: { isError: true } },
})

export const listRedirects = defineOperation({
  name: 'list_redirects',
  title: 'List the redirects of the site',
  description:
    "Lists the old paths of the site's entries that moved (move_entry) and where each goes now, newest first: what a site answers with a 301. Narrow it to a collection or a locale; pass the nextCursor of an answer as cursor for the next page.",
  input: z.strictObject({
    collection: collectionName.optional(),
    contentVersion,
    locale: locale.optional(),
    limit: z.number().int().min(1).max(500).default(100),
    cursor: z.string().min(1).optional(),
    changeset: changesetId
      .optional()
      .describe(
        'List the redirects this open ChangeSet adds when it goes live: one for each entry ever published that it moves.',
      ),
  }),
  output: z.object({
    outcome: z.enum(['ok']),
    redirects: z.array(redirect),
    nextCursor: z.string().nullable(),
  }),
  scopes: ['content:read'],
  effect: 'read',
  outcomes: { ok: { isError: false } },
})
