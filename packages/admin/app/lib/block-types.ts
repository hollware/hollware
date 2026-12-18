import { blockMigration, blockTypeName } from '@hollware/core'
import type { Api, Input, Output } from './api.ts'
import type { Held } from './draft.ts'
import { proposedRevision, readOver, revisionOf, type ReadOver, type Reconciling } from './over.ts'

export type StoredBlockType = NonNullable<Output<'get_block_type'>['blockType']>
export type BlockAffected = NonNullable<Output<'get_block_type'>['affected']>
type BlockDefinition = Omit<Input<'set_block_type'>, 'changeset' | 'name' | 'revision'>
type Migration = Input<'migrate_blocks'>['migration']

export function readBlockType(
  api: Api,
  name: string,
  changeset: string | null,
): Promise<ReadOver<Output<'get_block_type'>, StoredBlockType>> {
  return readOver(
    api,
    'blocks',
    name,
    changeset,
    (at) => api.call('get_block_type', at === null ? { name } : { name, changeset: at }),
    (answer) => answer.blockType ?? null,
  )
}

export function blockTypeSource(blockType: Reconciling<StoredBlockType> | null): string {
  if (blockType === null) {
    return JSON.stringify(
      {
        props: { type: 'object', properties: {}, additionalProperties: false },
        allowedIn: { collections: [], topLevel: true },
      },
      null,
      2,
    )
  }
  const { revision: _revision, over: _over, ...definition } = blockType
  return JSON.stringify(definition, null, 2)
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function blockDefinition(source: string): BlockDefinition | null {
  try {
    const parsed: unknown = JSON.parse(source)
    return isObject(parsed) && isObject(parsed['props']) && isObject(parsed['allowedIn'])
      ? (parsed as BlockDefinition)
      : null
  } catch {
    return null
  }
}

export function migrationOf(source: string): Migration | null {
  try {
    const parsed = blockMigration.safeParse(JSON.parse(source))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function saveBlockType(
  api: Api,
  changeset: string,
  name: string,
  { read: blockType }: Held<Reconciling<StoredBlockType> | null>,
  definition: BlockDefinition,
): Promise<Output<'set_block_type'>> {
  return api.call('set_block_type', {
    ...definition,
    changeset,
    name,
    ...revisionOf(blockType),
  })
}

export function deleteBlockType(
  api: Api,
  changeset: string,
  name: string,
  { read: blockType }: Held<Reconciling<StoredBlockType> | null>,
): Promise<Output<'delete_block_type'>> {
  return api.call('delete_block_type', {
    changeset,
    name,
    revision: proposedRevision(blockType),
  })
}

export function migratable(affected: BlockAffected): { id: string; revision: string }[] {
  return affected.entries.flatMap((use) =>
    use.revision === null || use.draft || use.pending.length > 0
      ? []
      : [{ id: use.entry, revision: use.revision }],
  )
}

export function proposeMigration(
  api: Api,
  changeset: string,
  name: string,
  migration: Migration,
  entries: readonly { id: string; revision: string }[],
): Promise<Output<'migrate_blocks'>> {
  return api.call('migrate_blocks', { changeset, name, migration, entries: [...entries] })
}

export function validBlockTypeName(name: string): boolean {
  return blockTypeName.safeParse(name).success
}
