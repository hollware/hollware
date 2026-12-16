import { HollwareError, type OperationByName, type OperationName } from '@hollware/core'
import type * as z from 'zod'
import type { Principal } from './auth/types.ts'

export interface Bound {
  readonly grant: string
  readonly agent: string
  readonly collections: readonly string[] | null
  readonly paths: readonly string[] | null
}

type Out<Name extends OperationName> = z.output<OperationByName<Name>['output']>

type Projected<Name extends OperationName> = (output: Out<Name>, bound: Bound) => Promise<Out<Name>>

export type Policy<Name extends OperationName> = 'deny' | 'confined' | Projected<Name>

export type Policies = { readonly [Name in OperationName]: Policy<Name> }

export function boundOf(principal: Principal): Bound | null {
  const grant = principal.kind === 'token' ? principal.agent?.grant : undefined
  if (grant === undefined || grant.kind === 'changeset_review') return null
  if (grant.collections === null && grant.paths === null) return null
  return {
    grant: grant.id,
    agent: grant.agentUserId,
    collections: grant.collections,
    paths: grant.paths,
  }
}

export function outsideBound(bound: Bound): HollwareError {
  return new HollwareError(
    'insufficient_scope',
    `This grant reaches only the entries of its collections (${bound.collections?.join(', ') ?? 'any'}) and paths (${bound.paths?.join(', ') ?? 'any'}), and the ChangeSets of its agent that hold nothing else, through the operations made for it.`,
    'Call what the grant covers, or ask a person of the admin for a grant that covers this.',
  )
}

const baseOf = (collection: string) => collection.split('@')[0] ?? collection

export const pathIn = (bound: Bound, path: string): boolean =>
  bound.paths === null || bound.paths.some((one) => path === one || path.startsWith(`${one}/`))

export const collectionIn = (bound: Bound, collection: string): boolean =>
  bound.collections === null || bound.collections.includes(baseOf(collection))

export function entryWithin(
  bound: Bound,
  entry: { readonly collection: string; readonly slugPath: string },
): boolean {
  return collectionIn(bound, entry.collection) && pathIn(bound, entry.slugPath)
}

const POLICIES: Policies = {
  abandon_changeset: 'confined',
  activate_changeset: 'deny',
  approve_review: 'deny',
  cancel_operation: 'deny',
  comment_review: 'deny',
  compare_content_versions: 'deny',
  compare_translation: 'confined',
  complete_upload: 'deny',
  connect_analytics: 'deny',
  content_stats: 'deny',
  create_changeset: 'confined',
  create_content_version: 'deny',
  create_draft: 'confined',
  create_site: 'deny',
  delete_block_type: 'deny',
  delete_content_version: 'deny',
  delete_entry: 'deny',
  delete_menu: 'deny',
  delete_recipe: 'deny',
  delete_section: 'confined',
  delete_site: 'deny',
  describe_site: async (output, bound) => {
    const { site } = output
    return {
      outcome: output.outcome,
      site: {
        key: site.key,
        locales: site.locales,
        defaultLocale: site.defaultLocale,
        ...(site.localeFallbacks === undefined ? {} : { localeFallbacks: site.localeFallbacks }),
        url: site.url,
        styleGuide: site.styleGuide,
        contracts: site.contracts,
        collections: site.collections.filter((collection) => collectionIn(bound, collection.name)),
      },
    }
  },
  disconnect_analytics: 'deny',
  enable_content_versions: 'deny',
  get_analytics: 'deny',
  get_asset: 'deny',
  get_block_type: 'deny',
  get_changeset: 'confined',
  get_entry: 'confined',
  get_menu: 'deny',
  get_operation: 'confined',
  get_recipe: 'deny',
  get_release: 'deny',
  get_review: 'deny',
  get_revision: 'deny',
  get_structure: 'deny',
  get_translations: 'deny',
  insert_section: 'confined',
  list_asset_usages: 'deny',
  list_assets: 'deny',
  list_backups: 'deny',
  list_changesets: 'confined',
  list_entries: 'confined',
  list_evidence: 'deny',
  list_grants: 'confined',
  list_operations: 'confined',
  list_redirects: 'deny',
  list_releases: 'deny',
  list_reviews: 'deny',
  list_revisions: 'confined',
  make_webhook_secret: 'deny',
  migrate_blocks: 'deny',
  move_entry: 'confined',
  move_section: 'confined',
  port_change: 'deny',
  preview_changeset: 'deny',
  preview_entry: 'deny',
  publish: 'deny',
  rebase_changeset: 'confined',
  record_evidence: 'deny',
  reject_review: 'deny',
  request_changes: 'deny',
  request_review: 'confined',
  request_upload: 'deny',
  resolve_item: 'confined',
  restore_content_version: 'deny',
  restore_entry: 'deny',
  restore_revision: 'deny',
  restore_site: 'deny',
  revoke_grant: 'deny',
  rollback_release: 'deny',
  schedule_unpublish: 'deny',
  search: 'confined',
  set_block_type: 'deny',
  set_collection: 'deny',
  set_content_version_alias: 'deny',
  set_layout: 'deny',
  set_menu: 'deny',
  set_recipe: 'deny',
  unpublish: 'deny',
  update_asset: 'deny',
  update_content_version: 'deny',
  update_draft: 'confined',
  update_fields: 'confined',
  update_section: 'confined',
  update_site: 'deny',
  upload_asset: 'deny',
  validate: 'confined',
}

export function policyOf(name: string): 'deny' | 'confined' | Projected<OperationName> {
  if (!Object.hasOwn(POLICIES, name)) return 'deny'
  const policy: 'deny' | 'confined' | Projected<OperationName> = Reflect.get(POLICIES, name)
  return policy
}

export function boundedPolicies(): Readonly<Record<string, 'deny' | 'confined'>> {
  return Object.fromEntries(
    Object.entries(POLICIES).map(([name, policy]) => [
      name,
      policy === 'deny' ? 'deny' : 'confined',
    ]),
  )
}

export async function projected(bound: Bound, name: string, output: unknown): Promise<unknown> {
  const policy = policyOf(name)
  if (policy === 'deny') throw outsideBound(bound)
  if (policy === 'confined') return output
  return policy(output as never, bound)
}
