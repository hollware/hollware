import { changesetReferrers } from './referrers.ts'
import {
  generationHash,
  HollwareError,
  PREVIEW_QUERY_PARAM,
  type GenerationItem,
} from '@hollware/core'
import { actorOf } from './actor.ts'
import { itemsAnswer } from './changeset-items.ts'
import type {
  HeldDefinition,
  ChangesetEntryView,
  ContentStore,
  ProductionBase,
  ReviewedItem,
  StoredChangeset,
  StoredChangesetReview,
} from '../ports.ts'
import { cursorOf, parseCursor } from './asset-reads.ts'
import {
  compiled,
  definitionChanges,
  definitionWhole,
  hashedChanges,
  menuChanges,
  versionChanges,
} from './promotion.ts'
import { planPort } from './port-plan.ts'
import { planItem } from './rebase.ts'
import type { OperationContext, OperationHandler, Pinned } from './types.ts'

export const createChangeset: OperationHandler<'create_changeset'> = async (input, context) => ({
  outcome: 'created',
  changeset: await context.store.createChangeset(context.site.key, {
    title: input.title,
    actor: actorOf(context),
  }),
})

function pageCursor(generation: number, hash: string, offset: number): string {
  return `${generation}.${hash.slice(0, 16)}.${offset}`
}

function cursorOffset(cursor: string, generation: number, hash: string): number | null {
  const parts = /^(\d+)\.([0-9a-f]{16})\.(\d+)$/.exec(cursor)
  if (parts === null) {
    throw new HollwareError(
      'invalid_input',
      `The cursor ${cursor} is not one get_changeset gave.`,
      'Pass the nextCursor of an answer as it came, or leave cursor out for the first page.',
    )
  }
  if (Number(parts[1]) !== generation || parts[2] !== hash.slice(0, 16)) return null
  return Number(parts[3])
}

export const getChangeset: OperationHandler<'get_changeset'> = async (input, context) => {
  const generation = await generationOf(context, input.id)
  if (generation === null) return { outcome: 'not_found' }
  const { items, hash } = generation
  const offset =
    input.cursor === undefined
      ? 0
      : cursorOffset(input.cursor, generation.changeset.generation, hash)
  if (offset === null) return { outcome: 'conflict' }
  if (input.definition !== undefined) {
    const { kind, name } = input.definition
    if (
      input.definition.generation !== generation.changeset.generation ||
      input.definition.hash !== hash
    ) {
      return { outcome: 'conflict' }
    }
    return {
      outcome: 'ok',
      changeset: generation.changeset,
      hash,
      base: generation.base,
      digest: await (await import('./review-target.ts')).reviewDigest(generation),
      definition: await definitionWhole(generation.definition, kind, name),
    }
  }
  const page =
    input.item === undefined
      ? items.slice(offset, offset + input.limit)
      : items.filter((item) => item.entry.id === input.item)
  const next = offset + input.limit
  const first = input.item === undefined && offset === 0
  const last = await context.store.lastChangesetDecision(context.site.key, input.id)
  const approval = (await import('./review-target.ts')).underReviewGrant(context)
    ? null
    : approvalOf(last, generation)
  const reviewed =
    approval === null || approval.generation === generation.changeset.generation
      ? null
      : last?.items
  const approved =
    reviewed === null || reviewed === undefined
      ? null
      : new Map(reviewed.map((item) => [item.entry, item]))
  const kept = new Set(items.map((item) => item.entry.id))
  return {
    outcome: 'ok',
    changeset: generation.changeset,
    hash,
    base: generation.base,
    digest: await (await import('./review-target.ts')).reviewDigest(generation),
    review: await context.store.pendingChangesetReview(context.site.key, input.id),
    approval:
      approval === null || approved === null
        ? approval
        : { ...approval, dropped: [...approved.keys()].filter((entry) => !kept.has(entry)) },
    scheduled: await context.store.scheduledActivation(context.site.key, input.id),
    items: await Promise.all(
      (await itemsAnswer(context, input.id, page)).map(async (item, index) => {
        const view = page[index]
        const conflicts =
          input.conflicts && item.stale && view !== undefined
            ? { conflicts: await conflictsOf(context, input.id, view) }
            : {}
        const since =
          approved === null || view === undefined
            ? {}
            : await sinceApproval(context, approved.get(view.entry.id), view, input.item)
        const port = view === undefined ? {} : await portOf(context, input.id, view)
        const translations = view === undefined ? {} : await translationsOf(context, input.id, view)
        if (input.item !== undefined) {
          return { ...item, ...translations, ...conflicts, ...port, ...since }
        }
        const { entry, revision, born, changes, movedFrom, stale, checks } = item
        return {
          entry,
          revision,
          born,
          changes,
          movedFrom,
          stale,
          ...translations,
          checks,
          ...conflicts,
          ...port,
          ...since,
        }
      }),
    ),
    menus: menuChanges(generation.definition),
    recipes: await definitionChanges(generation.definition, 'recipes'),
    layouts: await definitionChanges(generation.definition, 'layouts'),
    blocks: await definitionChanges(generation.definition, 'blocks'),
    versions: versionChanges(generation.definition),
    evidence: await (await import('./evidence.ts')).evidenceSummary(context, generation),
    total: items.length,
    nextCursor:
      input.item === undefined && next < items.length
        ? pageCursor(generation.changeset.generation, hash, next)
        : null,
    ...(first
      ? {
          referrers: await changesetReferrers(context, input.id, items, {
            ...context,
            site:
              compiled(context.site.key, JSON.parse(generation.definition.definition ?? 'null')) ??
              context.site,
          }),
        }
      : {}),
  }
}

export function reviewedOf(view: ChangesetEntryView): ReviewedItem {
  return {
    entry: view.entry.id,
    revision: view.revised ? view.revision.id : null,
    slugPath: view.movedFrom === null ? null : view.entry.slugPath,
    unpublish: view.unpublish,
  }
}

async function sinceApproval(
  context: OperationContext,
  was: ReviewedItem | undefined,
  view: ChangesetEntryView,
  whole: string | undefined,
) {
  if (was === undefined) return { sinceApproval: 'added' as const }
  const now = reviewedOf(view)
  if (
    now.revision === was.revision &&
    now.slugPath === was.slugPath &&
    now.unpublish === was.unpublish
  ) {
    return { sinceApproval: 'same' as const }
  }
  if (whole === undefined) return { sinceApproval: 'changed' as const }
  const { revision } = was
  const approved =
    revision === null
      ? null
      : ((await context.store.revisionMarkdown(context.site.key, [revision])).get(revision) ?? null)
  return { sinceApproval: 'changed' as const, approved }
}

async function translationsOf(
  context: OperationContext,
  changeset: string,
  view: ChangesetEntryView,
) {
  const { entry } = view
  const writes = !view.unpublish && (view.revised || entry.publishedRevision === null)
  const group = writes ? entry.translationGroup : entry.publishedGroup
  if (group === null) return {}
  const site = context.site.key
  const members = (
    await context.store.listTranslations(site, entry.collection, group, { changeset })
  ).filter((member) => member.entry.id !== entry.id)
  const states =
    members.length === 0
      ? new Map()
      : await context.store.translationStates(
          site,
          members.map((member) => member.revision.id),
          { changeset },
        )
  return {
    translations: members.flatMap((member) => {
      const state = states.get(member.revision.id)
      return state === undefined || state.locale !== entry.locale
        ? []
        : [{ entryId: member.entry.id, locale: member.entry.locale, outdated: state.outdated }]
    }),
  }
}

async function portOf(context: OperationContext, changeset: string, view: ChangesetEntryView) {
  if (view.port === null) return {}
  const source = await context.store.portSource(context.site.key, view.port.revision, changeset)
  if (source === null) return {}
  const plan = await planPort(context, changeset, view, source)
  return {
    port: {
      from: { entry: source.entryId, revision: source.revision.id, collection: source.collection },
      conflicts: plan.ok ? [] : [...plan.conflicts],
    },
  }
}

async function conflictsOf(context: OperationContext, changeset: string, view: ChangesetEntryView) {
  const plan = await planItem(context, changeset, view)
  return plan === null || plan.ok ? [] : [...plan.conflicts]
}

export function approvalOf(
  last: StoredChangesetReview | null,
  now: {
    readonly changeset: StoredChangeset
    readonly hash: string
    readonly base: ProductionBase
  },
) {
  if (last?.status !== 'approved') return null
  const { base, decision, decidedBy, decidedAt } = last
  if (base === null || decision === null || decidedBy === null || decidedAt === null) return null
  const reason =
    last.generation !== now.changeset.generation || last.hash !== now.hash
      ? ('changed' as const)
      : base.activationSeq !== now.base.activationSeq
        ? ('production_moved' as const)
        : null
  return {
    review: last.id,
    status: reason === null ? ('valid' as const) : ('void' as const),
    reason,
    generation: last.generation,
    hash: last.hash,
    base,
    decision,
    decidedBy,
    decidedAt,
  }
}

function generationItem(view: ChangesetEntryView): GenerationItem {
  const { entry } = view
  return {
    entry: entry.id,
    collection: entry.collection,
    locale: entry.locale,
    born: view.born,
    place:
      view.born || view.movedFrom !== null
        ? { slug: entry.slug, slugPath: entry.slugPath, parentId: entry.parentId }
        : null,
    unpublish: view.unpublish,
    markdown: view.revised ? view.revision.markdown : null,
  }
}

const READS = 3

export function movedSinceChecked(id: string): HollwareError {
  return new HollwareError(
    'conflict',
    `The ChangeSet ${id} changed between the check of this grant and its read.`,
    'Read it again: the grant is checked against the ChangeSet as it is then.',
  )
}

export async function generationOf(
  context: {
    readonly store: ContentStore
    readonly site: { readonly key: string }
    readonly pinned?: Pinned
  },
  id: string,
): Promise<{
  readonly changeset: StoredChangeset
  readonly items: readonly ChangesetEntryView[]
  readonly definition: HeldDefinition
  readonly hash: string
  readonly base: ProductionBase
} | null> {
  const site = context.site.key
  for (let read = 0; read < READS; read += 1) {
    const base = await context.store.productionBase(site)
    const changeset = await context.store.findChangeset(site, id)
    if (changeset === null) return null
    const items = await context.store.changesetItems(site, id)
    const definition = await context.store.changesetDefinition(site, id)
    const after = await context.store.findChangeset(site, id)
    if (after?.generation !== changeset.generation) continue
    const hash = await generationHash(items.map(generationItem), hashedChanges(definition))
    const { pinned } = context
    if (
      pinned !== undefined &&
      pinned.changeset === id &&
      (pinned.generation !== changeset.generation || pinned.hash !== hash)
    ) {
      throw movedSinceChecked(id)
    }
    return { changeset, items, definition, hash, base }
  }
  throw new HollwareError(
    'unavailable',
    `The ChangeSet ${id} changed while it was read, ${READS} times.`,
    'Read it again in a moment.',
  )
}

export function liveIn(view: ChangesetEntryView): boolean {
  return view.changed ? !view.unpublish : view.entry.status === 'published'
}

export const listChangesets: OperationHandler<'list_changesets'> = async (input, context) => {
  const rows = await context.store.listChangesets(context.site.key, {
    status: input.status,
    limit: input.limit + 1,
    cursor: parseCursor(input.cursor),
  })
  const page = rows.slice(0, input.limit)
  const last = page.at(-1)
  return {
    outcome: 'ok',
    changesets: page,
    nextCursor: rows.length > input.limit && last !== undefined ? cursorOf(last) : null,
  }
}

export const abandonChangeset: OperationHandler<'abandon_changeset'> = async (input, context) => {
  const site = context.site.key
  const abandoned = await context.store.abandonChangeset(site, input.id)
  if (abandoned !== null) return { outcome: 'abandoned', changeset: abandoned }
  const changeset = await context.store.findChangeset(site, input.id)
  return changeset === null ? { outcome: 'not_found' } : { outcome: 'not_open', changeset }
}

export const previewChangeset: OperationHandler<'preview_changeset'> = async (input, context) => {
  const site = context.site.key
  const changeset = await context.store.findChangeset(site, input.id)
  if (changeset === null) return { outcome: 'not_found' }
  if (changeset.status !== 'open') return { outcome: 'not_open', changeset }
  if (context.site.url === null) {
    throw new HollwareError(
      'invalid_input',
      `The site ${site} has no url, so a preview has no page to open.`,
      'Give the site its url with update_site, then ask for the preview again.',
    )
  }
  if (context.previews === undefined || context.previews === null) {
    throw new HollwareError(
      'unavailable',
      'This Hollware cannot make preview links: it has no HOLLWARE_SECRET of 32 characters or more.',
      'Set the Worker secret HOLLWARE_SECRET (`hollware deploy` makes one), then ask again.',
    )
  }
  const page = new URL(input.path, context.site.url)
  if (page.origin !== new URL(context.site.url).origin) {
    throw new HollwareError(
      'invalid_input',
      `The path ${input.path} leads off the site, to ${page.origin}.`,
      'Pass the path of a page of the site, such as /blog/summer/.',
    )
  }
  const minted = await context.previews.mint({
    site,
    target: { changeset: changeset.id, generation: changeset.generation },
    origin: page.origin,
    createdBy: actorOf(context).userId,
  })
  page.searchParams.set(PREVIEW_QUERY_PARAM, minted.ticket)
  return { outcome: 'ok', url: page.href, expiresAt: minted.expiresAt, changeset }
}
