import { namingOf, slugReferrers } from './referrers.ts'
import { HollwareError, type Scope } from '@hollware/core'
import type { EntryParent, StoredRedirect } from '../ports.ts'
import { conflictAt, entrySummary } from './answers.ts'
import { liveIn } from './changesets.ts'
import { notOpen } from './changeset-open.ts'
import { plannedRedirect, redirectView } from './redirects.ts'
import { collectionOfEntry } from './collections.ts'
import { productionBasis, withLiveDefinition } from './layout-basis.ts'
import { refuseVersionSlug } from './versions.ts'
import { plannedPaths } from './move-plan.ts'
import { takenFrom } from './route-owner.ts'
import { depthOf, descendantsSnapshot, heightOf, parentFor, TREE_ATTEMPTS, treeOf } from './tree.ts'
import type { OperationContext, OperationHandler } from './types.ts'

type MoveOutput = Awaited<ReturnType<OperationHandler<'move_entry'>>>
type InvalidParent = NonNullable<MoveOutput['reason']>

function invalid(reason: InvalidParent): MoveOutput {
  return { outcome: 'invalid_parent', reason }
}

function parentPathOf(slugPath: string): string | null {
  const slash = slugPath.lastIndexOf('/')
  return slash === -1 ? null : slugPath.slice(0, slash)
}

function ordered(ids: readonly string[], moving: string, index: number): string[] {
  const rest = ids.filter((id) => id !== moving)
  rest.splice(Math.min(index, rest.length), 0, moving)
  return rest
}

export const moveEntry: OperationHandler<'move_entry'> = async (input, context) => {
  if (input.changeset !== undefined) return moveIn(input, context, input.changeset)
  let judged = context
  for (let attempt = 1; attempt <= TREE_ATTEMPTS; attempt += 1) {
    const answer = await moveOnce(input, judged)
    if (answer === 'stale') judged = await withLiveDefinition(judged)
    else if (answer !== 'retry') return answer
  }
  const found = await context.store.findEntryById(context.site.key, input.id, 'head')
  if (found === null) return { outcome: 'not_found' }
  return {
    outcome: 'conflict',
    conflict: conflictAt(found.entry.version, found.entry.headRevision),
  }
}

async function moveOnce(
  input: Parameters<OperationHandler<'move_entry'>>[0],
  context: OperationContext,
): Promise<MoveOutput | 'retry' | 'stale'> {
  const site = context.site.key
  const found = await context.store.findEntryById(site, input.id, 'head')
  if (found === null) return { outcome: 'not_found' }
  const { entry } = found
  if (entry.version !== input.version) {
    return { outcome: 'conflict', conflict: conflictAt(entry.version, entry.headRevision) }
  }
  const collection = collectionOfEntry(context.site, entry)
  const nested = collection.nesting !== null
  if (!nested && (input.parent !== undefined || input.index !== undefined)) {
    return invalid('not_nested')
  }
  const slug = input.slug ?? entry.slug
  const parentSlug = input.parent === undefined ? entry.parent : input.parent
  const reparented = parentSlug !== entry.parent
  if (slug === entry.slug && !reparented && input.index === undefined) {
    return { outcome: 'unchanged', entry: entrySummary(found) }
  }
  const descendants = await context.store.descendantsOf(site, {
    collection: entry.collection,
    locale: entry.locale,
    slugPath: entry.slugPath,
  })
  let parent: EntryParent | null = null
  if (parentSlug !== null && !reparented) {
    const path = parentPathOf(entry.slugPath)
    if (entry.parentId !== null && path !== null) parent = { id: entry.parentId, slugPath: path }
  } else if (parentSlug !== null) {
    if (parentSlug === entry.slug || descendants.some((child) => child.slug === parentSlug)) {
      return invalid('cycle')
    }
    const placed = await parentFor(
      context,
      collection,
      entry.locale,
      parentSlug,
      heightOf(entry, descendants),
    )
    if ('problem' in placed) return invalid(placed.problem)
    if (entry.status === 'published' && placed.parent.entry.status !== 'published') {
      return invalid('unpublished')
    }
    parent = { id: placed.parent.id, slugPath: placed.parent.slugPath }
  }
  if (parent === null && (slug !== entry.slug || reparented)) {
    refuseVersionSlug(context.site, collection, slug)
  }
  const granted: readonly Scope[] = context.principal.scopes
  const slugPath = parent === null ? slug : `${parent.slugPath}/${slug}`
  const pathChanged = slugPath !== entry.slugPath
  if (entry.status === 'published' && !granted.includes('content:publish')) {
    throw new HollwareError(
      'insufficient_scope',
      'The entry is published: moving it changes a live URL or the order of the site, which takes content:publish.',
      'Move it in a ChangeSet and ask for a review, or ask someone who may publish.',
    )
  }
  const leaves = entry.status === 'published' && slug !== entry.slug
  const published = [entry, ...descendants].filter((one) => one.status === 'published')
  const answered = published.some(({ locale, slugPath: was }) => {
    const path = `${slugPath}${was.slice(entry.slugPath.length)}`
    return takenFrom(context.site, collection, locale, path) !== null
  })
  if (pathChanged && answered) return { outcome: 'taken' }
  let position: number | null = null
  const positions: { id: string; position: number }[] = []
  if (nested) {
    const ref = { collection: entry.collection, locale: entry.locale }
    const siblings = await context.store.childrenOf(
      site,
      { ...ref, parentId: parent?.id ?? null },
      'head',
    )
    const ids = siblings.map((sibling) => sibling.entry.id)
    const current = ids.indexOf(entry.id)
    const index = input.index ?? (current === -1 ? ids.length : current)
    const order = ordered(ids, entry.id, index)
    position = order.indexOf(entry.id)
    order.forEach((id, at) => {
      const sibling = siblings.find((one) => one.entry.id === id)
      if (id !== entry.id && sibling?.entry.position !== at) positions.push({ id, position: at })
    })
    if (reparented) {
      const left = await context.store.childrenOf(
        site,
        { ...ref, parentId: entry.parentId },
        'head',
      )
      left
        .filter((sibling) => sibling.entry.id !== entry.id)
        .forEach((sibling, at) => {
          if (sibling.entry.position !== at) positions.push({ id: sibling.entry.id, position: at })
        })
    }
  }
  const planned = plannedPaths({
    site: context.site,
    collection,
    entry,
    slug,
    slugPath,
    descendants,
    at: context.clock.now().toISOString(),
  })
  const basis = pathChanged ? await productionBasis(context) : undefined
  if (pathChanged) {
    const referrers = await slugReferrers(context, entry, slug, slugPath, planned)
    if (referrers.length > 0) return { outcome: 'blocked', entry: entrySummary(found), referrers }
  }
  const { events } = planned
  const written = await context.store.moveEntry(site, {
    entryId: entry.id,
    expectedVersion: input.version,
    slug,
    slugPath,
    parent,
    position,
    positions,
    subtree: planned.subtree,
    events,
    redirects: planned.redirects,
    descendants: descendantsSnapshot(descendants),
    livePaths: pathChanged ? planned.livePaths : [],
    tree: treeOf(context.site, entry.collection, entry.locale),
    ...(basis ? { basis } : {}),
    ...(leaves ? { naming: namingOf(context, entry) } : {}),
  })
  switch (written.outcome) {
    case 'moved': {
      if (events.length > 0) context.notify?.(events.map(({ event }) => event.id))
      const redirect: StoredRedirect = {
        id: '',
        collection: entry.collection,
        locale: entry.locale,
        from: entry.slug,
        to: slug,
        toCollection: entry.collection,
        toLocale: entry.locale,
        fromSlugPath: entry.slugPath,
        toSlugPath: slugPath,
        entryId: entry.id,
        createdAt: '',
      }
      return {
        outcome: 'moved',
        entry: entrySummary(written.view),
        ...(entry.publishedAt === null || !pathChanged
          ? {}
          : { redirect: redirectView(context, redirect) }),
      }
    }
    case 'tree_changed':
      return 'retry'
    case 'definition_changed':
      return 'stale'
    case 'taken':
      return { outcome: 'taken' }
    case 'conflict':
      return {
        outcome: 'conflict',
        conflict: conflictAt(written.currentVersion, written.headRevision),
      }
    case 'not_found':
    case 'too_large':
      return { outcome: 'not_found' }
  }
}

async function moveIn(
  input: Parameters<OperationHandler<'move_entry'>>[0],
  context: OperationContext,
  changeset: string,
): Promise<MoveOutput> {
  const site = context.site.key
  if (input.index !== undefined) {
    throw new HollwareError(
      'invalid_input',
      'In a ChangeSet an entry moves without index: its place among its siblings comes when the ChangeSet goes live.',
      'Leave index out, or move the entry outside the ChangeSet.',
    )
  }
  const found = await context.store.findEntryByIdIn(site, changeset, input.id)
  if (found === null) return { outcome: 'not_found' }
  const { entry } = found
  if (entry.version !== input.version) {
    return { outcome: 'conflict', conflict: conflictAt(entry.version, entry.headRevision) }
  }
  const collection = collectionOfEntry(context.site, entry)
  if (collection.nesting === null && input.parent !== undefined) return invalid('not_nested')
  const slug = input.slug ?? entry.slug
  const parentSlug = input.parent === undefined ? entry.parent : input.parent
  const reparented = parentSlug !== entry.parent
  if (slug === entry.slug && !reparented)
    return { outcome: 'unchanged', entry: entrySummary(found) }
  const children = await context.store.childrenIn(site, changeset, entry.id)
  if (children.length > 0) {
    throw new HollwareError(
      'invalid_input',
      `In a ChangeSet an entry moves without children, and ${entry.slug} has ${children.length}.`,
      'Move its children first, or move it outside the ChangeSet.',
    )
  }
  const ref = { collection: entry.collection, locale: entry.locale }
  let parent: { readonly id: string; readonly slugPath: string } | null = null
  if (parentSlug !== null && !reparented && entry.parentId !== null) {
    parent = { id: entry.parentId, slugPath: entry.slugPath.slice(0, -entry.slug.length - 1) }
  } else if (parentSlug !== null && collection.nesting !== null) {
    if (parentSlug === entry.slug) return invalid('cycle')
    const placed = await context.store.findEntryIn(site, changeset, { ...ref, slug: parentSlug })
    if (placed === null) return invalid('missing')
    if (depthOf(placed.entry.slugPath) + 1 > collection.nesting.maxDepth) {
      return invalid('too_deep')
    }
    if (liveIn(found) && !liveIn(placed)) return invalid('unpublished')
    parent = { id: placed.entry.id, slugPath: placed.entry.slugPath }
  }
  if (slug !== entry.slug) {
    const holder = await context.store.findEntryIn(site, changeset, { ...ref, slug })
    if (holder !== null) return { outcome: 'taken' }
  }
  if (parent === null) refuseVersionSlug(context.site, collection, slug)
  const slugPath = parent === null ? slug : `${parent.slugPath}/${slug}`
  const written = await context.store.moveIn(site, changeset, {
    entryId: entry.id,
    expectedVersion: input.version,
    slug,
    slugPath,
    parentId: parent?.id ?? null,
  })
  switch (written.outcome) {
    case 'moved': {
      const redirect = plannedRedirect(written.view)
      return {
        outcome: 'moved',
        entry: entrySummary(written.view),
        ...(redirect === null ? {} : { redirect: redirectView(context, redirect) }),
      }
    }
    case 'not_open':
      throw notOpen(changeset)
    case 'conflict':
      return {
        outcome: 'conflict',
        conflict: conflictAt(written.currentVersion, written.headRevision),
      }
    case 'not_found':
    case 'taken':
    case 'too_large':
      return { outcome: 'not_found' }
  }
}
