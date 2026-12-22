import {
  migratedProps,
  parseForEditing,
  stringifyBody,
  withFrontmatter,
  type BlockMigration,
} from '@hollware/core'
import { actorOf } from './actor.ts'
import type { BlockMigrationItem, BlockUse, EntryView } from '../ports.ts'
import { changedBlockTypes } from './block-types.ts'
import { blocksFor } from './blocks.ts'
import { generationOf } from './generation.ts'
import { collectionOfEntry } from './collections.ts'
import { judge, revisionOf, translationGroupOf } from './draft.ts'
import { formatFor } from './markdown-for.ts'
import { heldAt } from './recipes.ts'
import { sectionsFor } from './sections.ts'
import type { OperationContext, OperationHandler } from './types.ts'

type Reason = 'drifted' | 'draft' | 'pending' | 'in_changeset' | 'unchanged' | 'invalid'

type Conflict = {
  entry: string
  reason: Reason
  problems?: { path: string; message: string; fix: string }[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function decoded(props: Record<string, unknown>): Record<string, unknown> {
  const plain: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('$')) continue
    if (key.startsWith(':') && typeof value === 'string') {
      try {
        plain[key.slice(1)] = JSON.parse(value)
      } catch {
        plain[key.slice(1)] = value
      }
    } else {
      plain[key] = value
    }
  }
  return plain
}

function encoded(props: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const attributes: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === 'string') attributes[key] = value
    else attributes[`:${key}`] = JSON.stringify(value)
  }
  return attributes
}

function rewrite(nodes: unknown[], name: string, migration: BlockMigration): number {
  let changed = 0
  for (const node of nodes) {
    if (!Array.isArray(node)) continue
    if (node[0] === name && isRecord(node[1])) {
      const before = decoded(node[1])
      const after = migratedProps(before, migration)
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        node[1] = encoded(after)
        changed++
      }
    }
    changed += rewrite(node.slice(2), name, migration)
  }
  return changed
}

async function migrated(markdown: string, name: string, migration: BlockMigration) {
  const head = '---\n{}\n---\n'
  const body = (await withFrontmatter(markdown, {})).slice(head.length)
  const document = await parseForEditing(body)
  const changed = rewrite(document.nodes, name, migration)
  if (changed === 0) return null
  return stringifyBody(document)
}

async function plan(
  context: OperationContext,
  input: { readonly name: string; readonly migration: BlockMigration; readonly changeset: string },
  found: EntryView,
): Promise<{ readonly item: BlockMigrationItem } | { readonly conflict: Conflict }> {
  const { entry, revision } = found
  const collection = collectionOfEntry(context.site, entry)
  const body = await migrated(revision.markdown, input.name, input.migration)
  if (body === null) return { conflict: { entry: entry.id, reason: 'unchanged' } }
  const file = await withFrontmatter(`---\n---\n${body}`, revision.frontmatter)
  const { markdown, processed } = await formatFor(context.site, collection, file)
  if (!processed.ok) {
    return {
      conflict: {
        entry: entry.id,
        reason: 'invalid',
        problems: processed.violations.map(({ path, message, fix }) => ({ path, message, fix })),
      },
    }
  }
  const verdict = await judge(
    context,
    collection,
    { locale: entry.locale, slug: entry.slug, entryId: entry.id, slugPath: entry.slugPath },
    processed.value,
    'publish',
    { changeset: input.changeset },
  )
  if (!verdict.ok) {
    return {
      conflict: {
        entry: entry.id,
        reason: 'invalid',
        problems: verdict.errors.map(({ path, message, fix }) => ({ path, message, fix })),
      },
    }
  }
  const sectioned = await sectionsFor(context, {
    collection,
    markdown,
    processed: processed.value,
    prior: revision,
  })
  const prior = await context.store.blocksOf(context.site.key, revision.id)
  const blocked = await blocksFor(context, {
    collection,
    processed: processed.value,
    entryId: entry.id,
    sources: [revision],
    pins: (next) =>
      next.length === prior.length && next.every((block, at) => block.name === prior[at]?.name)
        ? prior.map((block, index) => ({ index, id: block.id }))
        : [],
  })
  if (!sectioned.ok || !blocked.ok) return { conflict: { entry: entry.id, reason: 'invalid' } }
  return {
    item: {
      entryId: entry.id,
      published: revision.id,
      translationGroup: translationGroupOf(collection, processed.value.frontmatter),
      revision: await revisionOf({
        markdown,
        processed: processed.value,
        collection,
        verdict,
        actor: actorOf(context),
        sections: sectioned.sections,
        blocks: blocked.blocks,
        translatedFrom: revision.translatedFrom,
      }),
    },
  }
}

function reasonOf(
  use: BlockUse | undefined,
  found: EntryView | null,
  revision: string,
  inChangeset: boolean,
): Reason | null {
  if (found === null || found.entry.publishedRevision !== revision) return 'drifted'
  if (inChangeset) return 'in_changeset'
  if (found.entry.headRevision !== found.entry.publishedRevision) return 'draft'
  if (use !== undefined && use.pending.length > 0) return 'pending'
  if (use?.revisionId !== revision) return 'unchanged'
  return null
}

export const migrateBlocks: OperationHandler<'migrate_blocks'> = async (input, context) => {
  const key = context.site.key
  const held = await heldAt(context, input.changeset)
  if (!changedBlockTypes(held).includes(input.name)) {
    return {
      outcome: 'conflicts',
      conflicts: input.entries.map((one) => ({ entry: one.id, reason: 'unchanged' as const })),
    }
  }
  const generation = await generationOf(context, input.changeset)
  if (generation === null || generation.changeset.status !== 'open') return { outcome: 'not_open' }
  const holding = new Set(generation.items.map((view) => view.entry.id))
  const uses = new Map(
    (
      await context.store.blockUses(key, {
        names: [input.name],
        limit: input.entries.length,
        changeset: input.changeset,
        entries: input.entries.map((one) => one.id),
      })
    ).map((use) => [use.entryId, use]),
  )
  const conflicts: Conflict[] = []
  const items: BlockMigrationItem[] = []
  for (const asked of input.entries) {
    const found = await context.store.findEntryById(key, asked.id, 'published')
    const reason = reasonOf(uses.get(asked.id), found, asked.revision, holding.has(asked.id))
    if (reason !== null || found === null) {
      conflicts.push({ entry: asked.id, reason: reason ?? 'drifted' })
      continue
    }
    const planned = await plan(context, input, found)
    if ('conflict' in planned) conflicts.push(planned.conflict)
    else items.push(planned.item)
  }
  if (conflicts.length > 0) return { outcome: 'conflicts', conflicts }
  const written = await context.store.migrateBlocksIn(key, input.changeset, {
    generation: generation.changeset.generation,
    block: input.name,
    items,
  })
  if (written.outcome === 'not_open') return { outcome: 'not_open' }
  if (written.outcome !== 'migrated') {
    return {
      outcome: 'conflicts',
      conflicts: input.entries.map((one) => ({ entry: one.id, reason: 'drifted' as const })),
    }
  }
  return { outcome: 'migrated', migrated: items.map((item) => item.entryId) }
}
