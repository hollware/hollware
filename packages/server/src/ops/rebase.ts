import {
  hashedSections,
  HollwareError,
  mergeEntry,
  type EntryPlace,
  type MergeConflict,
  type MergeResolution,
  type MergeSide,
  type OperationByName,
  type ResolvedCollection,
} from '@hollware/core'
import type * as z from 'zod'
import type { ChangesetEntryView, NewRevision, RebaseItem, TranslationSource } from '../ports.ts'
import { actorOf } from './actor.ts'
import { verdictView } from './answers.ts'
import { generationOf } from './changesets.ts'
import { collectionOfEntry } from './collections.ts'
import { dependenciesOf } from './dependencies.ts'
import { formatFor, judge, revisionOf, translationGroupOf, typedBlocks } from './draft.ts'
import { firstSections, sectionsFor, storedOf } from './sections.ts'
import type { OperationContext, OperationHandler } from './types.ts'

export type Resolution = z.output<OperationByName<'resolve_item'>['input']>['resolutions'][number]

export interface Choices {
  readonly merge: readonly MergeResolution[]
  readonly kept: ReadonlySet<string>
}

type Plan =
  | { readonly ok: false; readonly conflicts: readonly MergeConflict[] }
  | {
      readonly ok: true
      readonly item: RebaseItem
      readonly written: {
        readonly markdown: string
        readonly verdict: ReturnType<typeof verdictView>
      } | null
    }

export const NO_CHOICES: Choices = { merge: [], kept: new Set() }

export function placeAt(slugPath: string): EntryPlace {
  const slugs = slugPath.split('/')
  return { slug: slugs.at(-1) ?? slugPath, parent: slugs.at(-2) ?? null, position: null }
}

function dropsMove(view: ChangesetEntryView, merged: EntryPlace, there: EntryPlace): boolean {
  return view.movedFrom !== null && merged.slug === there.slug && merged.parent === there.parent
}

function placeOnly(place: EntryPlace): MergeSide {
  return { markdown: '', frontmatter: {}, sections: [], place }
}

export interface Side {
  readonly id: string
  readonly markdown: string
  readonly frontmatter: Readonly<Record<string, unknown>>
}

async function published(
  context: OperationContext,
  entryId: string,
  revisionId: string | null,
): Promise<Side | null> {
  if (revisionId === null) return null
  const revision = await context.store.findRevision(context.site.key, revisionId)
  if (revision !== null) return revision
  throw new HollwareError(
    'internal',
    `The revision ${revisionId} of the entry ${entryId} is gone.`,
    'Read the ChangeSet again with get_changeset.',
  )
}

export async function sideOf(
  context: OperationContext,
  collection: ResolvedCollection,
  entryId: string,
  revision: Side | null,
  place: EntryPlace,
): Promise<MergeSide> {
  if (revision === null) return { markdown: '', frontmatter: {}, sections: [], place }
  const { markdown } = revision
  const sections =
    (await context.store.unitsOf(context.site.key, revision.id))?.sections ??
    (await firstSections(context.site, collection, entryId, markdown))
  return {
    markdown,
    frontmatter: revision.frontmatter,
    sections: sections.map((section) => ({
      id: section.id,
      markdown: markdown.slice(section.mdStart, section.mdEnd),
    })),
    place,
  }
}

function unprocessable(entryId: string): HollwareError {
  return new HollwareError(
    'invalid_input',
    `The merged Markdown of the entry ${entryId} is no file Hollware can store.`,
    'Give the sections and fields of resolve_item a Markdown and values that parse, or write the entry again with update_draft in the ChangeSet.',
  )
}

export interface MergeSides {
  readonly collection: ResolvedCollection
  readonly entry: ChangesetEntryView['entry']
  readonly base: MergeSide
  readonly ours: MergeSide
  readonly theirs: MergeSide
  readonly prior: Side
  readonly others?: readonly Side[]
  readonly translatedFrom: TranslationSource | null
}

type Merged =
  | { readonly ok: false; readonly conflicts: readonly MergeConflict[] }
  | {
      readonly ok: true
      readonly place: EntryPlace
      readonly markdown: string
      readonly translationGroup: string | null
      readonly revision: NewRevision
      readonly verdict: ReturnType<typeof verdictView>
    }

export async function planMerge(
  context: OperationContext,
  changeset: string,
  sides: MergeSides,
  choices: Choices = NO_CHOICES,
): Promise<Merged> {
  const { collection, entry } = sides
  const merged = mergeEntry({
    base: sides.base,
    ours: sides.ours,
    theirs: sides.theirs,
    fields: collection.fields,
    resolutions: choices.merge,
  })
  if (!merged.ok) return { ok: false, conflicts: merged.conflicts }
  const { markdown, processed } = await formatFor(context.site, collection, merged.markdown)
  if (!processed.ok) throw unprocessable(entry.id)
  const dependencies = (
    await dependenciesOf(context, {
      changeset,
      collection,
      entry,
      frontmatter: processed.value.frontmatter,
      sections: merged.sections,
      processed: processed.value,
    })
  ).filter((conflict) => !choices.kept.has(conflict.id))
  if (dependencies.length > 0) return { ok: false, conflicts: dependencies }
  const verdict = await judge(
    context,
    collection,
    { locale: entry.locale, slug: entry.slug, entryId: entry.id, slugPath: entry.slugPath },
    processed.value,
    'write',
    context.store.lookup(context.site.key, changeset),
  )
  const next = await hashedSections(markdown, processed.value, collection.body.split)
  const sections =
    next.length === merged.sections.length
      ? storedOf(
          next,
          merged.sections.map((section) => section.id),
        )
      : (
          await sectionsFor(context, {
            collection,
            markdown,
            processed: processed.value,
            prior: { ...sides.prior, entryId: entry.id },
          })
        ).sections
  return {
    ok: true,
    place: merged.place,
    markdown,
    translationGroup: translationGroupOf(collection, processed.value.frontmatter),
    revision: await revisionOf({
      markdown,
      processed: processed.value,
      collection,
      verdict,
      actor: actorOf(context),
      sections,
      blocks: await typedBlocks(context, {
        collection,
        processed: processed.value,
        entryId: entry.id,
        sources: [sides.prior, ...(sides.others ?? [])],
      }),
      translatedFrom: sides.translatedFrom,
    }),
    verdict: verdictView(verdict),
  }
}

export async function planItem(
  context: OperationContext,
  changeset: string,
  view: ChangesetEntryView,
  choices: Choices = NO_CHOICES,
): Promise<Plan | null> {
  const site = context.site.key
  const production = await context.store.findEntryById(site, view.entry.id, 'head')
  const theirs = production?.entry.publishedRevision ?? null
  if (production === null || theirs === null) return null
  const there = production.entry.slugPath
  const was = view.basePlace ?? there
  if (theirs === view.baseRevision && was === there) return null
  const places = { base: placeAt(was), ours: placeAt(view.entry.slugPath), theirs: placeAt(there) }
  const base = { entryId: view.entry.id, base: theirs, basePlace: there, translationGroup: null }
  if (!view.revised) {
    const moved = mergeEntry({
      base: placeOnly(places.base),
      ours: placeOnly(places.ours),
      theirs: placeOnly(places.theirs),
      fields: {},
      resolutions: choices.merge,
    })
    if (!moved.ok) return { ok: false, conflicts: moved.conflicts }
    const dropMove = dropsMove(view, moved.place, places.theirs)
    return { ok: true, item: { ...base, dropMove, revision: null }, written: null }
  }
  const collection = collectionOfEntry(context.site, view.entry)
  const id = view.entry.id
  const produced = await published(context, id, theirs)
  const merged = await planMerge(
    context,
    changeset,
    {
      collection,
      entry: view.entry,
      base: await sideOf(
        context,
        collection,
        id,
        await published(context, id, view.baseRevision),
        places.base,
      ),
      ours: await sideOf(context, collection, id, view.revision, places.ours),
      theirs: await sideOf(context, collection, id, produced, places.theirs),
      prior: view.revision,
      others: produced === null ? [] : [produced],
      translatedFrom: view.revision.translatedFrom,
    },
    choices,
  )
  if (!merged.ok) return merged
  return {
    ok: true,
    item: {
      ...base,
      dropMove: dropsMove(view, merged.place, places.theirs),
      translationGroup: merged.translationGroup,
      revision: merged.revision,
    },
    written: { markdown: merged.markdown, verdict: merged.verdict },
  }
}

export function tooLarge(entryId: string, bytes: number, limit: number): HollwareError {
  return new HollwareError(
    'invalid_input',
    `The merged revision of the entry ${entryId} is ${bytes} bytes, over the limit of ${limit} bytes.`,
    'Shorten the entry in the ChangeSet with update_draft, then rebase again.',
  )
}

export const rebaseChangeset: OperationHandler<'rebase_changeset'> = async (input, context) => {
  const generation = await generationOf(context, input.id)
  if (generation === null) return { outcome: 'not_found' }
  const { changeset } = generation
  if (changeset.status !== 'open') return { outcome: 'not_open', changeset }
  const items: RebaseItem[] = []
  const conflicts: { entry: string; conflicts: MergeConflict[] }[] = []
  for (const view of generation.items) {
    const plan = await planItem(context, input.id, view)
    if (plan === null) continue
    if (plan.ok) items.push(plan.item)
    else conflicts.push({ entry: view.entry.id, conflicts: [...plan.conflicts] })
  }
  if (conflicts.length > 0) return { outcome: 'conflicts', changeset, conflicts }
  if (items.length === 0) return { outcome: 'unchanged', changeset }
  const written = await context.store.rebaseIn(context.site.key, input.id, {
    generation: changeset.generation,
    items,
  })
  if (written.outcome === 'too_large') {
    throw tooLarge(written.entryId, written.bytes, written.limit)
  }
  if (written.outcome !== 'rebased') return { outcome: written.outcome, changeset }
  const after = await context.store.findChangeset(context.site.key, input.id)
  return {
    outcome: 'rebased',
    changeset: after ?? changeset,
    rebased: items.map((item) => item.entryId),
  }
}

function invalid(resolution: Resolution, needs: string): HollwareError {
  return new HollwareError(
    'invalid_input',
    `A resolution of kind ${resolution.kind} needs ${needs}.`,
    'Name each unit as its conflict does: a field by field, a section or a dependency by id, and settle it with take, or with value for a field and markdown for a section.',
  )
}

export function choicesOf(resolutions: readonly Resolution[]): Choices {
  const merge: MergeResolution[] = []
  const kept = new Set<string>()
  for (const resolution of resolutions) {
    const { kind, take } = resolution
    if (kind === 'field') {
      const { field } = resolution
      if (field === undefined) throw invalid(resolution, 'field')
      merge.push(
        take === undefined ? { kind, field, value: resolution.value } : { kind, field, take },
      )
    } else if (kind === 'section') {
      const { id, markdown } = resolution
      if (id === undefined) throw invalid(resolution, 'id')
      if (take !== undefined) merge.push({ kind, id, take })
      else if (markdown !== undefined) merge.push({ kind, id, markdown })
      else throw invalid(resolution, 'take or markdown')
    } else if (kind === 'dependency') {
      if (resolution.id === undefined || take !== 'ours') {
        throw invalid(resolution, 'id and take ours')
      }
      kept.add(resolution.id)
    } else {
      if (take === undefined) throw invalid(resolution, 'take')
      merge.push({ kind, take })
    }
  }
  return { merge, kept }
}
