import {
  BUILT_IN_CONTRACT_IDS,
  CATALOG,
  HollwareError,
  OPERATION_NAMES,
  OPERATIONS,
} from '@hollware/core'
import { describe, expect, it } from 'vite-plus/test'
import * as z from 'zod'

import { BOUNDED_OPERATIONS } from '../src/boundary.ts'
import { admit, ENTRY_CONTRACTS, pathIn, scrub } from '../src/bounded.ts'
import type { OperationContext } from '../src/ops/types.ts'
import type { ContentStore } from '../src/ports.ts'
import { CLOCK, SITE, STORE, tokenPrincipal } from './mcp/support.ts'

const NAMES: readonly string[] = OPERATION_NAMES

const ALLOWED = [
  'abandon_changeset',
  'create_changeset',
  'create_draft',
  'delete_section',
  'describe_site',
  'get_changeset',
  'get_entry',
  'insert_section',
  'list_entries',
  'move_entry',
  'move_section',
  'port_change',
  'request_review',
  'resolve_item',
  'search',
  'update_draft',
  'update_fields',
  'update_section',
  'validate',
]

const DENIED = [
  'activate_changeset',
  'approve_review',
  'cancel_operation',
  'comment_review',
  'compare_content_versions',
  'compare_translation',
  'complete_upload',
  'connect_analytics',
  'content_stats',
  'create_content_version',
  'create_site',
  'delete_block_type',
  'delete_content_version',
  'delete_entry',
  'delete_menu',
  'delete_recipe',
  'delete_site',
  'disconnect_analytics',
  'enable_content_versions',
  'get_analytics',
  'get_asset',
  'get_block_type',
  'get_menu',
  'get_operation',
  'get_recipe',
  'get_release',
  'get_review',
  'get_revision',
  'get_structure',
  'get_translations',
  'list_asset_usages',
  'list_assets',
  'list_backups',
  'list_changesets',
  'list_evidence',
  'list_grants',
  'list_operations',
  'list_redirects',
  'list_releases',
  'list_reviews',
  'list_revisions',
  'make_webhook_secret',
  'migrate_blocks',
  'preview_changeset',
  'preview_entry',
  'publish',
  'rebase_changeset',
  'record_evidence',
  'reject_review',
  'request_changes',
  'request_upload',
  'restore_content_version',
  'restore_entry',
  'restore_revision',
  'restore_site',
  'revoke_grant',
  'rollback_release',
  'schedule_unpublish',
  'set_block_type',
  'set_collection',
  'set_content_version_alias',
  'set_layout',
  'set_menu',
  'set_recipe',
  'unpublish',
  'update_asset',
  'update_content_version',
  'update_site',
  'upload_asset',
]

const READING = [
  'entry-parent',
  'internal-links-resolve',
  'reference',
  'translation-pair',
  'unique-slug',
  'unique-translation',
]

const SELF = [
  'asset-exists',
  'banned-words',
  'comark-parse',
  'components',
  'disallowed-attribute',
  'field-length',
  'field-pattern',
  'frontmatter-syntax',
  'images-have-alt',
  'layout-exists',
  'raw-html',
  'required-to-publish',
  'reserved-slugs',
  'schema',
  'size-limit',
  'unknown-component',
  'unsafe-url',
]

const CLEARED = [
  'alternates.[].path',
  'alternates.[].url',
  'ancestors.[].path',
  'conflicts.[].entry.path',
  'entries.[].path',
  'entry.path',
  'items.[].entry.path',
  'ported.[].path',
  'redirect.fromPath',
  'redirect.toPath',
  'references.*.[].path',
  'referrers.[].entry.path',
  'related.[].path',
  'results.[].entry.path',
  'results.[].passage.url',
  'site.url',
  'unchanged.[].path',
]

const SLUGS = 'the slugs of the entry and its ancestors, which the bounds name, not its route'
const POINTER = 'a JSON Pointer into the frontmatter and body of the entry'
const MOVED = 'the slugs a dependency names its entry by now, judged against the bounds'

const KEPT: Readonly<Record<string, string>> = {
  'blocks.[].path': 'the indexes of a block in the document of the entry',
  'conflicts.[].conflicts.[].path': MOVED,
  'conflicts.[].entry.slugPath': SLUGS,
  'conflicts.[].path': MOVED,
  'entries.[].slugPath': SLUGS,
  'entry.lastPublication.acknowledged.[].path': POINTER,
  'entry.lastPublication.verdict.errors.[].path': POINTER,
  'entry.lastPublication.verdict.warnings.[].path': POINTER,
  'entry.slugPath': SLUGS,
  'entry.verdict.errors.[].path': POINTER,
  'entry.verdict.warnings.[].path': POINTER,
  'items.[].conflicts.[].path': MOVED,
  'items.[].entry.slugPath': SLUGS,
  'items.[].port.conflicts.[].path': MOVED,
  'items.[].verdict.errors.[].path': POINTER,
  'items.[].verdict.warnings.[].path': POINTER,
  'layout.nodes.[].href': 'the url a recipe or a field of the content sets on a link, as written',
  'ported.[].slugPath': SLUGS,
  'references.*.[].slugPath': SLUGS,
  'referrers.[].entry.slugPath': SLUGS,
  'referrers.[].verdict.errors.[].path': POINTER,
  'referrers.[].verdict.warnings.[].path': POINTER,
  'related.[].slugPath': SLUGS,
  'results.[].entry.slugPath': SLUGS,
  'site.collections.[].contentVersions.urlStrategy': 'how a version of the content names its urls',
  'unchanged.[].slugPath': SLUGS,
  'verdict.errors.[].path': POINTER,
  'verdict.warnings.[].path': POINTER,
}

function routed(root: unknown): string[] {
  const found: string[] = []
  const defs = Object(Object(root).$defs)
  const walk = (given: unknown, at: string[]): void => {
    const ref: unknown = Object(given).$ref
    const one = Object(typeof ref === 'string' ? defs[ref.split('/').at(-1) ?? ''] : given)
    for (const [key, next] of Object.entries<unknown>(Object(one.properties))) {
      if (/path|url|href/i.test(key)) found.push([...at, key].join('.'))
      walk(next, [...at, key])
    }
    if (typeof one.items === 'object') walk(one.items, [...at, '[]'])
    if (typeof one.additionalProperties === 'object') walk(one.additionalProperties, [...at, '*'])
    for (const next of [...(one.anyOf ?? []), ...(one.oneOf ?? []), ...(one.allOf ?? [])]) {
      walk(next, at)
    }
  }
  walk(root, [])
  return found
}

const placed = (position: string, leaf: unknown, base: object = {}): object => {
  const put = (at: unknown, [key = '', ...rest]: string[]): unknown =>
    key === '[]'
      ? [put({}, rest)]
      : {
          ...Object(at),
          [key === '*' ? 'any' : key]:
            rest.length === 0 ? leaf : put(Reflect.get(Object(at), key), rest),
        }
  return Object(put(base, position.split('.')))
}

const reached = (answer: unknown, position: string): unknown =>
  position
    .split('.')
    .reduce<unknown>(
      (at, key) => Reflect.get(Object(at), key === '[]' ? 0 : key === '*' ? 'any' : key),
      answer,
    )

const BOUNDS = { collections: ['guides'], paths: ['handbook'], changeset: null }

const entry = (collection: string, slugPath: string) => ({
  id: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW',
  collection,
  slugPath,
})

describe('the operations of a bounded token', () => {
  it('allows the operations pinned here and denies every other one by name', () => {
    expect([...BOUNDED_OPERATIONS].toSorted()).toEqual(ALLOWED)
    expect(NAMES.filter((name) => ALLOWED.includes(name) === DENIED.includes(name))).toEqual([])
    expect(DENIED.filter((name) => !NAMES.includes(name))).toEqual([])
  })
})

describe('the findings a bounded token reads in a stored verdict', () => {
  it('leave out every rule that reads other entries, each rule classified here', () => {
    const names = [...new Set([...CATALOG.map((rule) => rule.name), ...BUILT_IN_CONTRACT_IDS])]

    expect([...ENTRY_CONTRACTS].toSorted()).toEqual(READING)
    expect(names.filter((name) => READING.includes(name) === SELF.includes(name))).toEqual([])
    expect([...READING, ...SELF].filter((name) => !names.includes(name))).toEqual([])
  })
})

describe('the bounds of a token', () => {
  it('reach a path and every path under it, and no path that only starts like it', () => {
    expect(
      ['handbook', 'handbook/setup', 'handbook-2', 'other/handbook', ''].map((path) =>
        pathIn(BOUNDS, path),
      ),
    ).toEqual([true, true, false, false, false])
  })

  it('leave out of a list what lies outside, by itself or as the entry of an item', () => {
    expect(
      scrub(BOUNDS, {
        entries: [
          entry('guides', 'handbook/a'),
          entry('guides', 'other'),
          entry('blog', 'handbook'),
        ],
        results: [{ entry: entry('guides', 'handbook') }, { entry: entry('guides@2', 'secret') }],
      }),
    ).toEqual({
      entries: [entry('guides', 'handbook/a')],
      results: [{ entry: entry('guides', 'handbook') }],
    })
  })

  it('take for an entry only what has an entry id, a collection and a path', () => {
    const place = { collection: 'guides', slugPath: 'other' }

    expect(scrub(BOUNDS, { place, list: [place] })).toEqual({ place, list: [place] })
  })

  it('refuse an answer that names an entry outside them anywhere else', () => {
    expect(() =>
      scrub(BOUNDS, { outcome: 'ok', port: { from: { entry: entry('guides', 'other') } } }),
    ).toThrow(
      'This token reaches only entries of guides under handbook, by the operations made for it.',
    )
  })
})

describe('the errors a bounded token reads', () => {
  it('refuse one that names an entry outside its bounds, and pass one that names an entry inside', async () => {
    const inside = 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW'
    const placesOf: ContentStore['placesOf'] = async (_site, id) => [
      { collection: 'guides', slugPath: id === inside ? 'handbook/a' : 'other' },
    ]
    const context: OperationContext = {
      site: SITE,
      principal: tokenPrincipal(),
      view: 'head',
      store: { ...STORE, placesOf },
      clock: CLOCK,
      client: null,
      requestId: 'req_bounded',
    }
    const failing = (id: string) =>
      admit('describe_site', {}, context, BOUNDS, async () => {
        throw new HollwareError('invalid_input', `The entry ${id} is in the way.`, 'Move it.')
      })

    await expect(failing('ent_01JAB3XQ8ZK4M6N2P5R7S9T0VX')).rejects.toThrow(
      'This token reaches only entries of guides under handbook, by the operations made for it.',
    )
    await expect(failing(inside)).rejects.toThrow(`The entry ${inside} is in the way.`)
  })
})

describe('the translations a bounded token reads', () => {
  it('read an ancestor outside its bounds as published and leave out every other entry outside', async () => {
    const group = (status: 'draft' | 'published', locale: string, slugPath: string) => ({
      id: `ent_${locale}`,
      collection: 'guides',
      locale,
      slug: slugPath.split('/').at(-1) ?? '',
      slugPath,
      status,
      translationGroup: 'hand',
    })
    const lookup: ContentStore['lookup'] = () => ({
      lookupMany: async () => [],
      translations: async () => [
        group('draft', 'en', 'handbook/setup/step'),
        group('draft', 'es', 'handbook'),
        group('draft', 'fr', 'handbook/other'),
      ],
    })
    const context: OperationContext = {
      site: SITE,
      principal: tokenPrincipal(),
      view: 'head',
      store: { ...STORE, lookup },
      clock: CLOCK,
      client: null,
      requestId: 'req_bounded',
    }
    let read: unknown

    const bounds = { ...BOUNDS, paths: ['handbook/setup'] }
    await admit('describe_site', {}, context, bounds, async (_input, { store }) => {
      read = await store.lookup(SITE.key).translations('guides', 'hand')
      return { site: { collections: [] } }
    })

    expect(read).toEqual([
      group('draft', 'en', 'handbook/setup/step'),
      group('published', 'es', 'handbook'),
    ])
  })
})

describe('the answers a bounded token reads', () => {
  const inside = 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW'
  const away = 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VX'
  const gone = 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VY'
  const placesOf: ContentStore['placesOf'] = async (_site, id) =>
    id === gone || id.startsWith('rev_')
      ? []
      : [{ collection: 'guides', slugPath: id === inside ? 'handbook/a' : 'other' }]
  const sealer = {
    seal: async (value: string, name: string) => `sealed:${name}:${value}`,
    unseal: async (sealed: string, name: string) =>
      sealed.startsWith(`sealed:${name}:`) ? sealed.slice(`sealed:${name}:`.length) : null,
  }
  const context: OperationContext = {
    site: SITE,
    principal: tokenPrincipal(),
    view: 'head',
    store: { ...STORE, placesOf },
    clock: CLOCK,
    client: null,
    requestId: 'req_bounded',
    sealer,
  }
  const finding = (contract: string, id: string) => ({
    contract,
    severity: 'error',
    message: `It links ${id}.`,
  })

  it('leave out of a stored verdict a finding of a rule that reads other entries before judging what it names', async () => {
    const verdict = {
      ok: false,
      errors: [finding('reference', away), finding('schema', gone)],
      warnings: [finding('internal-links-resolve', away)],
    }
    const found = {
      outcome: 'found',
      entry: {
        id: inside,
        collection: 'guides',
        slugPath: 'handbook/a',
        verdict,
        lastPublication: { revision: 'rev_x', verdict },
      },
    }
    const judged = { ok: false, errors: [finding('schema', gone)], warnings: [] }

    const answer = await admit('get_entry', { collection: 'guides' }, context, BOUNDS, async () =>
      structuredClone(found),
    )

    expect(answer).toEqual({
      outcome: 'found',
      entry: {
        ...found.entry,
        verdict: judged,
        lastPublication: { revision: 'rev_x', verdict: judged },
      },
    })
  })

  it('pass an error that names an entry or a revision nothing holds, and refuse one naming an entry outside', async () => {
    const failing = (text: string) =>
      admit('describe_site', {}, context, BOUNDS, async () => {
        throw new HollwareError('invalid_input', text, 'Fix it.')
      })

    await expect(failing(`No ${gone}.`)).rejects.toThrow(`No ${gone}.`)
    await expect(failing('No rev_01JAB3XQ8ZK4M6N2P5R7S9T0VZ.')).rejects.toThrow(
      'No rev_01JAB3XQ8ZK4M6N2P5R7S9T0VZ.',
    )
    await expect(failing(`No ${away}.`)).rejects.toThrow(
      'This token reaches only entries of guides under handbook, by the operations made for it.',
    )
  })

  it('clear every route an allowed operation answers, and keep each other field named like one for its reason', async () => {
    const positions = OPERATIONS.filter(({ name }) => BOUNDED_OPERATIONS.has(name)).flatMap(
      (spec) => routed(z.toJSONSchema(spec.output, { io: 'output', unrepresentable: 'any' })),
    )
    const route = '/guides/handbook/a/'
    const read = async (position: string) => {
      const name = position === 'site.url' ? 'describe_site' : 'validate'
      const base = name === 'describe_site' ? { site: { collections: [] } } : {}
      const answer = await admit(name, {}, context, BOUNDS, async () =>
        placed(position, route, base),
      )
      return reached(answer, position) ?? null
    }

    expect([...new Set(positions)].toSorted()).toEqual(
      [...CLEARED, ...Object.keys(KEPT)].toSorted(),
    )
    expect(await Promise.all(CLEARED.map(read))).toEqual(CLEARED.map(() => null))
    expect(await Promise.all(Object.keys(KEPT).map(read))).toEqual(
      Object.keys(KEPT).map(() => route),
    )
  })

  it('answer no public path or URL of an entry in what search, list_entries and get_entry read', async () => {
    const routed = { ...entry('guides', 'handbook/a'), path: '/guides/handbook/a/' }
    const hidden = { ...entry('guides', 'handbook/a'), path: null }
    const read = (name: string, answer: object) =>
      admit(name, { collection: 'guides' }, context, BOUNDS, async () => structuredClone(answer))

    const found = await read('search', {
      outcome: 'ok',
      results: [
        {
          entry: routed,
          passage: { heading: 'A', text: 'Plan.', url: 'https://example.com/guides/handbook/a/' },
        },
      ],
    })
    const listed = await read('list_entries', { outcome: 'ok', entries: [routed] })
    const got = await read('get_entry', {
      outcome: 'found',
      entry: { ...routed, verdict: { ok: true, errors: [], warnings: [] }, lastPublication: null },
      references: { see: [routed] },
      blocks: [{ id: 'blk_a', path: [0, 1] }],
    })

    expect(found).toEqual({
      outcome: 'ok',
      results: [{ entry: hidden, passage: { heading: 'A', text: 'Plan.', url: null } }],
    })
    expect(listed).toEqual({ outcome: 'ok', entries: [hidden], nextCursor: null })
    expect(got).toEqual({
      outcome: 'found',
      entry: { ...hidden, verdict: { ok: true, errors: [], warnings: [] }, lastPublication: null },
      references: { see: [hidden] },
      blocks: [{ id: 'blk_a', path: [0, 1] }],
    })
  })

  it('keep a field named passage or path of the content as it is written', async () => {
    const frontmatter = {
      passage: { heading: 'Kept', url: 'https://example.com/kept/' },
      path: '/kept/',
      see: { ...entry('guides', 'handbook/b'), path: '/guides/handbook/b/' },
    }
    const routed = {
      ...entry('guides', 'handbook/a'),
      path: '/guides/handbook/a/',
      frontmatter,
    }
    const hidden = { ...routed, path: null }
    const read = (name: string, answer: object) =>
      admit(name, { collection: 'guides' }, context, BOUNDS, async () => structuredClone(answer))

    const found = await read('search', {
      outcome: 'ok',
      results: [{ entry: routed, passage: { heading: 'A', text: 'Plan.', url: null } }],
    })
    const got = await read('get_entry', {
      outcome: 'found',
      entry: { ...routed, verdict: { ok: true, errors: [], warnings: [] }, lastPublication: null },
      document: { passage: { url: 'https://example.com/doc/' }, path: '/doc/' },
    })

    expect(found).toEqual({
      outcome: 'ok',
      results: [{ entry: hidden, passage: { heading: 'A', text: 'Plan.', url: null } }],
    })
    expect(got).toEqual({
      outcome: 'found',
      entry: { ...hidden, verdict: { ok: true, errors: [], warnings: [] }, lastPublication: null },
      document: { passage: { url: 'https://example.com/doc/' }, path: '/doc/' },
    })
  })

  it('read a search answer without results, a result without an entry, or a null element', async () => {
    const read = (answer: object) =>
      admit('search', { query: 'plan' }, context, BOUNDS, async () => structuredClone(answer))

    expect(await read({ outcome: 'ok' })).toEqual({ outcome: 'ok' })
    expect(
      await read({ outcome: 'ok', results: [{ entry: null, passage: { url: '/a/' } }] }),
    ).toEqual({ outcome: 'ok', results: [{ entry: null, passage: { url: null } }] })
    expect(await read({ outcome: 'ok', results: [null, { entry: null, passage: null }] })).toEqual({
      outcome: 'ok',
      results: [null, { entry: null, passage: null }],
    })
    expect(
      await read({ outcome: 'ok', items: [null], conflicts: [null], referrers: [null] }),
    ).toEqual({ outcome: 'ok', items: [null], conflicts: [null], referrers: [null] })
  })

  it('hand list_entries only the cursors they sealed and seal every cursor they answer', async () => {
    const asked: unknown[] = []
    const list = (input: object, given: OperationContext = context) =>
      admit('list_entries', input, given, BOUNDS, async (one) => {
        asked.push(Reflect.get(one, 'cursor'))
        return { outcome: 'ok', entries: [entry('guides', 'handbook/a')], nextCursor: 'raw' }
      })
    const place = 'list_entries tok_01JAB3XQ8ZK4M6N2P5R7S9T0VB'

    const first = await list({ collection: 'guides' })
    const next = await list({ collection: 'guides', cursor: `sealed:${place}:raw` })

    expect([first, next]).toEqual(
      Array.from({ length: 2 }, () => ({
        outcome: 'ok',
        entries: [entry('guides', 'handbook/a')],
        nextCursor: `sealed:${place}:raw`,
      })),
    )
    expect(asked).toEqual([undefined, 'raw'])
    await expect(list({ collection: 'guides', cursor: 'raw' })).rejects.toThrow(
      'The cursor is not valid for this listing.',
    )
    await expect(list({ collection: 'guides' }, { ...context, sealer: undefined })).rejects.toThrow(
      'This Hollware cannot seal a cursor: it has no HOLLWARE_SECRET of 32 characters or more.',
    )
    expect(asked).toEqual([undefined, 'raw'])
  })
})

describe('the site a bounded token describes', () => {
  it('names no collection outside its bounds in the schemas, props and contracts of the collections it reaches', async () => {
    const rule = (id: string, collection: string) => ({
      id,
      rule: { name: 'reference', params: { field: 'see', collection } },
    })
    const resolved = (name: string, contracts: unknown[]) => [name, { name, contracts }]
    const site: OperationContext['site'] = {
      ...SITE,
      collections: new Map(
        JSON.parse(
          JSON.stringify([
            resolved('guides', [
              rule('see-guides', 'guides'),
              rule('see-blog', 'blog'),
              { id: 'links' },
            ]),
            resolved('guides@2', [rule('see-guides', 'guides'), rule('see-home', 'home')]),
            resolved('blog', []),
          ]),
        ),
      ),
    }
    const pointing = (collection: string, more: object = {}) => ({
      type: 'string',
      'x-hollware': { reference: { collection, by: 'id' }, ...more },
    })
    const described = (name: string) => ({
      name,
      schema: {
        properties: {
          mine: pointing('guides'),
          theirs: pointing('blog'),
          indexed: pointing('home', { index: true }),
          list: { type: 'array', items: pointing('blog') },
        },
      },
      routes: { en: `/${name}/:slug/` },
      components: [{ name: 'Card', props: { properties: { author: pointing('blog') } } }],
      contracts: [
        { id: 'see-guides', description: 'Names guides.' },
        { id: 'see-blog', description: 'Names blog.' },
        { id: 'see-home', description: 'Names home.' },
        { id: 'links', description: 'Links resolve.' },
      ],
      contentVersions: {
        urlStrategy: 'clean',
        versions: [{ key: '2', copiedFrom: '1' }],
        aliases: {},
      },
    })
    const context: OperationContext = {
      site,
      principal: tokenPrincipal(),
      view: 'head',
      store: STORE,
      clock: CLOCK,
      client: null,
      requestId: 'req_bounded',
    }

    const answer = await admit('describe_site', {}, context, BOUNDS, async () => ({
      outcome: 'ok',
      site: {
        key: 'playground',
        locales: ['en'],
        defaultLocale: 'en',
        url: 'https://example.com',
        styleGuide: null,
        contracts: [],
        collections: [described('guides'), described('blog')],
        menus: ['main'],
      },
    }))

    expect(answer).toEqual({
      outcome: 'ok',
      site: {
        key: 'playground',
        locales: ['en'],
        defaultLocale: 'en',
        url: null,
        styleGuide: null,
        contracts: [],
        collections: [
          {
            name: 'guides',
            schema: {
              properties: {
                mine: pointing('guides'),
                theirs: { type: 'string' },
                indexed: { type: 'string', 'x-hollware': { index: true } },
                list: { type: 'array', items: { type: 'string' } },
              },
            },
            routes: {},
            components: [{ name: 'Card', props: { properties: { author: { type: 'string' } } } }],
            contracts: [
              { id: 'see-guides', description: 'Names guides.' },
              { id: 'links', description: 'Links resolve.' },
            ],
            contentVersions: {
              urlStrategy: 'clean',
              versions: [{ key: '2', copiedFrom: '1' }],
              aliases: {},
            },
          },
        ],
      },
    })
  })
})
