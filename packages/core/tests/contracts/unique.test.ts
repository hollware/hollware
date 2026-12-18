import { describe, expect, it } from 'vite-plus/test'

import { isRefusal, REFUSAL_CONTRACT_IDS } from '../../src/contracts/builtin.ts'
import {
  childrenViolation,
  parentViolation,
  publishedTranslationViolation,
  routeViolation,
  uniqueSlugViolation,
  uniqueTranslationViolation,
} from '../../src/contracts/unique.ts'

describe('the unique-slug and unique-translation violations', () => {
  it('name the entry that holds the slug, and how to go on', () => {
    expect(uniqueSlugViolation('ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW')).toStrictEqual({
      contract: 'unique-slug',
      severity: 'error',
      path: '',
      message:
        'Another entry of this collection and locale, ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW, already has this slug.',
      fix: 'Choose another slug, or change the entry ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW with update_draft.',
      params: { holder: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW' },
    })
  })

  it('point at the field of the translation group, escaped as a JSON Pointer', () => {
    expect(
      uniqueTranslationViolation('ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW', 'i18n/group'),
    ).toStrictEqual({
      contract: 'unique-translation',
      severity: 'error',
      path: '/frontmatter/i18n~1group',
      message:
        'Another entry of this collection and locale, ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW, already belongs to this translation group.',
      fix: 'Give "i18n/group" another value, or change the entry ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW with update_draft: a translation group holds one entry per locale.',
      params: { field: 'i18n/group', holder: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW' },
    })
  })

  it('tell a group another entry holds where this one would be published, by its own code', () => {
    expect(publishedTranslationViolation('ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW', 'group')).toStrictEqual({
      contract: 'unique-translation',
      severity: 'error',
      path: '/frontmatter/group',
      message:
        'Another entry of this collection and locale, ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW, holds this translation group, so this entry cannot be published in it.',
      fix: 'Publish it once ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW leaves the group, in one publication with it if need be, or give "group" another value: a translation group publishes one entry per locale.',
      code: 'unique-translation.publication',
      params: { field: 'group', holder: 'ent_01JAB3XQ8ZK4M6N2P5R7S9T0VW' },
    })
  })

  it('make the write refused', () => {
    expect(uniqueSlugViolation('x').contract).toBe('unique-slug')
    expect(uniqueTranslationViolation('x', 'group').contract).toBe('unique-translation')
    expect(REFUSAL_CONTRACT_IDS).toEqual(
      expect.arrayContaining(['unique-slug', 'unique-translation']),
    )
  })
})

describe('the violation of a nested entry that cannot go under its parent', () => {
  it('says why, by the reason, and what to do', () => {
    expect(parentViolation('too_deep', { parent: 'refunds', maxDepth: 3 })).toStrictEqual({
      contract: 'entry-parent',
      severity: 'error',
      path: '',
      message:
        'Under "refunds", the entry would be deeper than the 3 levels the collection allows.',
      fix: 'Put it under an entry nearer the root, or raise nesting.maxDepth with set_collection.',
      params: { reason: 'too_deep', parent: 'refunds' },
    })
    expect(parentViolation('missing', { parent: 'billing', maxDepth: 3 }).message).toBe(
      'The collection and locale have no entry "billing" to put it under.',
    )
    expect(parentViolation('not_nested', { parent: 'billing', maxDepth: null }).fix).toBe(
      'Leave parent out, or give the collection nesting with set_collection.',
    )
  })
})

describe('isRefusal', () => {
  it('holds for a file that is not stored, and not for a path another route answers', () => {
    expect([
      isRefusal(uniqueSlugViolation('ent_1')),
      isRefusal(routeViolation('/docs/new/', { collection: 'home' })),
      isRefusal({ contract: 'schema' }),
      isRefusal(parentViolation('missing', { parent: 'guides', maxDepth: 2 })),
      isRefusal(parentViolation('unpublished', { parent: 'guides', maxDepth: 2 })),
      isRefusal(childrenViolation(['intro'])),
      isRefusal(uniqueTranslationViolation('ent_1', 'group')),
      isRefusal(publishedTranslationViolation('ent_1', 'group')),
    ]).toEqual([true, false, false, true, false, false, true, false])
  })
})
