import {
  blockId,
  matchBlocks,
  nodeAt,
  outlineBlocks,
  blockText,
  type BlockMatchProblem,
  type BlockPin,
  type OutlinedBlock,
  type ProcessedMarkdown,
  type ResolvedCollection,
  type ResolvedSite,
} from '@hollware/core'
import type { StoredBlock } from '../ports.ts'
import { processFor } from './markdown-for.ts'
import type { OperationContext } from './types.ts'

export interface BlockSource {
  readonly id: string
  readonly markdown: string
  readonly document?: { readonly nodes: readonly unknown[] }
}

export type Blocked =
  | { readonly ok: true; readonly blocks: StoredBlock[] }
  | { readonly ok: false; readonly problems: readonly BlockMatchProblem[] }

export function outlineOf(
  collection: ResolvedCollection,
  processed: ProcessedMarkdown,
): Promise<OutlinedBlock[]> {
  return outlineBlocks(
    processed.document.nodes,
    processed.extracted.components,
    (name) => collection.components.get(name)?.block !== undefined,
  )
}

async function nodesOf(
  site: ResolvedSite,
  collection: ResolvedCollection,
  source: BlockSource,
): Promise<readonly unknown[]> {
  if (source.document !== undefined) return source.document.nodes
  const processed = await processFor(site, collection, source.markdown)
  return processed.ok ? processed.value.document.nodes : []
}

async function priorOf(
  context: Pick<OperationContext, 'site' | 'store'>,
  collection: ResolvedCollection,
  sources: readonly BlockSource[],
) {
  const all = await Promise.all(
    sources.map(async (source) => {
      const stored = await context.store.blocksOf(context.site.key, source.id)
      if (stored.length === 0) return []
      const nodes = await nodesOf(context.site, collection, source)
      return stored.map((block) => ({
        id: block.id,
        name: block.name,
        parent: block.parent,
        slot: block.slot,
        hash: block.hash,
        text: () => blockText(nodeAt(nodes, block.path)),
      }))
    }),
  )
  return all.flat()
}

export async function blocksFor(
  context: Pick<OperationContext, 'site' | 'store'>,
  input: {
    readonly collection: ResolvedCollection
    readonly processed: ProcessedMarkdown
    readonly entryId: string | null
    readonly sources: readonly BlockSource[]
    readonly pins?: (next: readonly OutlinedBlock[]) => readonly BlockPin[]
  },
): Promise<Blocked> {
  const next = await outlineOf(input.collection, input.processed)
  if (next.length === 0) return { ok: true, blocks: [] }
  const prior = await priorOf(context, input.collection, input.sources)
  const seed = [
    input.entryId ?? blockId('first', next.map((block) => block.hash).join(',')),
    ...input.sources.map((source) => source.id),
  ].join(':')
  const match = matchBlocks(prior, next, { seed, pins: input.pins?.(next) ?? [] })
  if (!match.ok) return { ok: false, problems: match.problems }
  return {
    ok: true,
    blocks: next.map((block, index) => ({
      id: match.ids[index] ?? '',
      name: block.name,
      parent: block.parent === null ? null : (match.ids[block.parent] ?? null),
      slot: block.slot,
      hash: block.hash,
      line: block.line,
      path: block.path,
    })),
  }
}
