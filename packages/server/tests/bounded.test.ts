import { BUILT_IN_CONTRACT_IDS, CATALOG, HollwareError, OPERATION_NAMES } from '@hollware/core'
import { describe, expect, it } from 'vite-plus/test'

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
    const findEntryById: ContentStore['findEntryById'] = async (_site, id) =>
      JSON.parse(
        JSON.stringify({
          entry: { collection: 'guides', slugPath: id === inside ? 'handbook/a' : 'other' },
        }),
      )
    const context: OperationContext = {
      site: SITE,
      principal: tokenPrincipal(),
      view: 'head',
      store: { ...STORE, findEntryById },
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
