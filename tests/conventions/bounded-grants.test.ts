import { describe, expect, it } from 'vite-plus/test'

import { OPERATION_NAMES } from '../../packages/core/src/operations/index.ts'
import { boundedPolicies, policyOf } from '../../packages/server/src/bounds.ts'
import { confinedRules } from '../../packages/server/src/confined.ts'
import { COMPACT_TOOLS } from '../../packages/server/src/mcp/compact/tools.ts'
import {
  checkBoundedGrants,
  type BoundedGrantsInput,
  type BoundedPolicy,
} from '../guards/bounded-grants.ts'
import { describeViolations } from '../guards/types.ts'

const CONFINED: readonly string[] = [
  'abandon_changeset',
  'compare_translation',
  'create_changeset',
  'create_draft',
  'delete_section',
  'describe_site',
  'get_changeset',
  'get_entry',
  'get_operation',
  'insert_section',
  'list_changesets',
  'list_entries',
  'list_grants',
  'list_operations',
  'list_revisions',
  'move_entry',
  'move_section',
  'rebase_changeset',
  'request_review',
  'resolve_item',
  'search',
  'update_draft',
  'update_fields',
  'update_section',
  'validate',
]

const STORE_CONFINED: readonly string[] = [
  'abandonChangeset',
  'alternatesOf',
  'appendRevision',
  'blocksOf',
  'cancelActivation',
  'changesetContributors',
  'changesetDefinition',
  'changesetItems',
  'childrenIn',
  'childrenOf',
  'createChangeset',
  'createEntry',
  'createEntryIn',
  'deepestDepth',
  'descendantsOf',
  'evidenceTally',
  'findChangeset',
  'findChangesetReview',
  'findEntry',
  'findEntryById',
  'findEntryByIdIn',
  'findEntryIn',
  'findOperation',
  'findReview',
  'findRevision',
  'findSummaries',
  'lastChangesetDecision',
  'lastPublication',
  'layoutNames',
  'linkedPages',
  'listChangesets',
  'listEntries',
  'listGrants',
  'listOperations',
  'listRevisions',
  'listTranslations',
  'lookup',
  'menuTargets',
  'moveEntry',
  'moveIn',
  'pendingChangesetReview',
  'portIn',
  'portSource',
  'productionBase',
  'publishedAs',
  'rebaseIn',
  'redirectOf',
  'referrers',
  'relatedOf',
  'requestChangesetReview',
  'requestReview',
  'reviewItems',
  'reviseIn',
  'revisionMarkdown',
  'scheduledActivation',
  'searchEntries',
  'summariesBySlug',
  'translationStates',
  'unitsOf',
  'unpublishIn',
  'unpublishOf',
  'within',
]

const UNKNOWN = ['no_such_operation', 'toString', '__proto__', 'constructor', 'hasOwnProperty']

const resolved = (name: string): BoundedPolicy => (policyOf(name) === 'deny' ? 'deny' : 'confined')

describe('bounded grants', () => {
  it('give every operation its own policy and every method of the store its rule, confine only the pinned ones, and deny any other name', () => {
    const violations = checkBoundedGrants({
      boundsPath: 'packages/server/src/bounds.ts',
      toolsPath: 'packages/server/src/mcp/compact/tools.ts',
      operations: OPERATION_NAMES,
      policies: boundedPolicies(),
      confined: CONFINED,
      unknown: UNKNOWN.map((name) => [name, resolved(name)]),
      tools: COMPACT_TOOLS.map(({ name, bounded, operations }) => ({ name, bounded, operations })),
      storePath: 'packages/server/src/confined.ts',
      storeRules: confinedRules(),
      storeConfined: STORE_CONFINED,
    })
    expect(describeViolations(violations)).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    const base: BoundedGrantsInput = {
      boundsPath: 'bounds.ts',
      toolsPath: 'tools.ts',
      operations: ['get_entry', 'publish'],
      policies: { get_entry: 'confined', publish: 'deny' },
      confined: ['get_entry'],
      unknown: [['toString', 'deny']],
      tools: [{ name: 'read_site', bounded: 'operations', operations: ['get_entry'] }],
      storePath: 'confined.ts',
      storeRules: { findEntry: 'confined', publishRevision: 'refused' },
      storeConfined: ['findEntry'],
    }
    const check = (change: Partial<BoundedGrantsInput>) =>
      describeViolations(checkBoundedGrants({ ...base, ...change }))

    it('accepts every operation with a policy and the confined ones pinned', () => {
      expect(check({})).toEqual([])
    })

    it('reports an operation with no policy, a policy of no operation, and a confinement the guard does not pin', () => {
      expect(
        check({
          operations: ['get_entry', 'publish', 'delete_entry'],
          policies: { get_entry: 'confined', publish: 'confined', gone: 'deny' },
        }),
      ).toEqual([
        'bounds.ts: [bounded-grants/missing] delete_entry has no policy for a bounded grant: deny it, or confine its input and output.',
        'bounds.ts: [bounded-grants/unpinned] publish is confined, but the guard does not pin it: review its check and projection, then pin it.',
        'bounds.ts: [bounded-grants/gone] gone has a policy, but no operation has that name.',
      ])
    })

    it('reports a pinned operation its policy denies, and a name with no policy that is not denied', () => {
      expect(
        check({ confined: ['get_entry', 'publish'], unknown: [['toString', 'confined']] }),
      ).toEqual([
        'bounds.ts: [bounded-grants/pinned] publish is pinned as confined, but its policy denies it.',
        'bounds.ts: [bounded-grants/default] toString, which is no operation, is confined: a name with no own policy is denied.',
      ])
    })

    it('reports a compact tool with no answer for a bounded grant, or running an operation with no policy', () => {
      expect(
        check({ tools: [{ name: 'read_site', bounded: 'allow', operations: ['get_menu'] }] }),
      ).toEqual([
        'tools.ts: [bounded-grants/tool] read_site is allow for a bounded grant: say operations or deny.',
        'tools.ts: [bounded-grants/tool-operation] read_site runs get_menu, which has no policy.',
      ])
    })

    it('reports a compact tool that runs operations for a bounded grant when each one denies it', () => {
      expect(
        check({
          tools: [{ name: 'upload_asset', bounded: 'operations', operations: ['publish'] }],
        }),
      ).toEqual([
        'tools.ts: [bounded-grants/tool-denied] upload_asset runs operations for a bounded grant, but every one it runs denies it: say deny.',
      ])
    })

    it('reports a method of the confined store the guard does not pin, and a pinned one it refuses', () => {
      expect(
        check({
          storeRules: { findEntry: 'confined', publishRevision: 'confined' },
          storeConfined: ['findEntry', 'trashEntry'],
        }),
      ).toEqual([
        'confined.ts: [bounded-grants/store-unpinned] publishRevision answers a bounded grant, but the guard does not pin it: review what it hides, then pin it.',
        'confined.ts: [bounded-grants/store-pinned] trashEntry is pinned, but the store refuses it.',
      ])
    })
  })
})
