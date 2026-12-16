import { describe, expect, it } from 'vite-plus/test'

import { OPERATION_NAMES } from '../../packages/core/src/operations/index.ts'
import { boundedPolicies, policyOf } from '../../packages/server/src/bounds.ts'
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

const UNKNOWN = ['no_such_operation', 'toString', '__proto__', 'constructor', 'hasOwnProperty']

const resolved = (name: string): BoundedPolicy => (policyOf(name) === 'deny' ? 'deny' : 'confined')

describe('bounded grants', () => {
  it('give every operation its own policy, confine only the pinned ones, and deny any other name', () => {
    const violations = checkBoundedGrants({
      boundsPath: 'packages/server/src/bounds.ts',
      toolsPath: 'packages/server/src/mcp/compact/tools.ts',
      operations: OPERATION_NAMES,
      policies: boundedPolicies(),
      confined: CONFINED,
      unknown: UNKNOWN.map((name) => [name, resolved(name)]),
      tools: COMPACT_TOOLS.map(({ name, bounded, operations }) => ({ name, bounded, operations })),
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
  })
})
