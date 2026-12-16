import {
  matchBlocks,
  newId,
  nodeAt,
  outlineBlocks,
  blockText,
  type ProcessedMarkdown,
  type ResolvedCollection,
} from '@hollware/core'
import type { D1Like } from '../db/d1.ts'

interface StoredRow {
  readonly id: string
  readonly name: string
  readonly parent: string | null
  readonly slot: string | null
  readonly hash: string
  readonly path: string
}

export async function blocksAgain(
  db: D1Like,
  input: {
    readonly site: string
    readonly revisionId: string
    readonly collection: ResolvedCollection
    readonly before: string
    readonly processed: ProcessedMarkdown
    readonly now: string
  },
): Promise<D1PreparedStatement[]> {
  const { results: stored } = await db
    .prepare(
      `SELECT block_id AS id, name, parent_block_id AS parent, slot, hash, path FROM revision_blocks
        WHERE site_id = ?1 AND revision_id = ?2 ORDER BY position`,
    )
    .bind(input.site, input.revisionId)
    .all<StoredRow>()
  const next = await outlineBlocks(
    input.processed.document.nodes,
    input.processed.extracted.components,
    (name) => input.collection.components.get(name)?.block !== undefined,
  )
  const nodes: readonly unknown[] = Reflect.get(Object(JSON.parse(input.before)), 'nodes') ?? []
  const same =
    next.length === stored.length && next.every((block, at) => block.name === stored[at]?.name)
  const match = matchBlocks(
    stored.map((block) => ({
      id: block.id,
      name: block.name,
      parent: block.parent,
      slot: block.slot,
      hash: block.hash,
      text: () => blockText(nodeAt(nodes, JSON.parse(block.path) as number[])),
    })),
    next,
    {
      seed: `${input.revisionId}:reparse`,
      pins: same ? stored.map((block, index) => ({ index, id: block.id })) : [],
    },
  )
  if (!match.ok) return []
  return [
    db
      .prepare('DELETE FROM revision_blocks WHERE site_id = ?1 AND revision_id = ?2')
      .bind(input.site, input.revisionId),
    ...next.map((block, position) =>
      db
        .prepare(
          `INSERT INTO revision_blocks (id, site_id, revision_id, position, block_id, name,
             parent_block_id, slot, hash, line, path, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)`,
        )
        .bind(
          newId('rbk'),
          input.site,
          input.revisionId,
          position,
          match.ids[position] ?? '',
          block.name,
          block.parent === null ? null : (match.ids[block.parent] ?? null),
          block.slot,
          block.hash,
          block.line,
          JSON.stringify(block.path),
          input.now,
        ),
    ),
  ]
}
