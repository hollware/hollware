import { HollwareError, type EntryLookup } from '@hollware/core'
import { notOpen } from './ops/changeset-open.ts'
import { collectionIn, entryWithin, outsideBound, pathIn, type Bound } from './bounds.ts'
import type {
  ChangesetEntryView,
  ContentStore,
  EntryView,
  StoredChangeset,
  View,
  WriteRefusal,
} from './ports.ts'

interface Confinement {
  readonly bound: Bound
  readonly raw: ContentStore
  readonly entries: Set<string>
  readonly changesets: Map<string, number>
}

type Rule<Name extends keyof ContentStore> =
  | 'refused'
  | ((store: ContentStore, confinement: Confinement) => ContentStore[Name])

type Rules = { readonly [Name in keyof ContentStore]: Rule<Name> }

type Placed = { readonly id: string; readonly collection: string; readonly slugPath: string }

export function moved(): HollwareError {
  return new HollwareError(
    'conflict',
    'What this answer is read from moved while it was read.',
    'Call it again.',
  )
}

function inside(confinement: Confinement, entry: Placed): boolean {
  if (entryWithin(confinement.bound, entry)) {
    confinement.entries.add(entry.id)
    return true
  }
  if (confinement.entries.has(entry.id)) throw moved()
  return false
}

function viewInside(confinement: Confinement, view: ChangesetEntryView): boolean {
  const placed =
    (view.movedFrom === null || pathIn(confinement.bound, view.movedFrom.slugPath)) &&
    (view.basePlace === null || pathIn(confinement.bound, view.basePlace))
  if (!placed) {
    if (confinement.entries.has(view.entry.id)) throw moved()
    return false
  }
  return inside(confinement, view.entry)
}

const kept = <Value extends { readonly entry: Placed }>(
  confinement: Confinement,
  values: readonly Value[],
): Value[] => values.filter((value) => inside(confinement, value.entry))

const one = <Value extends { readonly entry: Placed }>(
  confinement: Confinement,
  value: Value | null,
): Value | null => (value !== null && inside(confinement, value.entry) ? value : null)

async function portInside(
  confinement: Confinement,
  site: string,
  revision: string,
  changeset: string,
): Promise<boolean> {
  const source = await confinement.raw.portSource(site, revision, changeset)
  return source !== null && (await entryInside(confinement, site, source.entryId))
}

async function covered(
  confinement: Confinement,
  site: string,
  id: string,
): Promise<StoredChangeset | null> {
  const { raw, bound } = confinement
  const changeset = await raw.findChangeset(site, id)
  const known = confinement.changesets.get(id)
  if (changeset === null || changeset.createdBy !== bound.agent) {
    if (known !== undefined) throw moved()
    return null
  }
  const [definition, items] = await Promise.all([
    raw.changesetDefinition(site, id),
    raw.changesetItems(site, id),
  ])
  const sources = await Promise.all(
    items.map((view) =>
      view.port === null
        ? Promise.resolve(true)
        : portInside(confinement, site, view.port.revision, id),
    ),
  )
  const holds =
    definition.changes.length === 0 &&
    items.every((view) => viewInside(confinement, view)) &&
    sources.every(Boolean)
  const after = await raw.findChangeset(site, id)
  if (after?.generation !== changeset.generation) throw moved()
  if (!holds) {
    if (known !== undefined) throw moved()
    return null
  }
  if (known !== undefined && known !== changeset.generation) throw moved()
  confinement.changesets.set(id, changeset.generation)
  return changeset
}

async function ownChangeset(confinement: Confinement, site: string, id: string): Promise<void> {
  if ((await covered(confinement, site, id)) === null) throw notOpen(id)
}

function wrote<Result>(confinement: Confinement, id: string, result: Result): Result {
  confinement.changesets.delete(id)
  return result
}

async function viewed(confinement: Confinement, site: string, view: View): Promise<void> {
  if (typeof view === 'object' && 'changeset' in view) {
    await ownChangeset(confinement, site, view.changeset)
  }
}

async function entryInside(confinement: Confinement, site: string, id: string): Promise<boolean> {
  const found = await confinement.raw.findEntryById(site, id, 'head')
  return found !== null && inside(confinement, found.entry)
}

async function revisionInside(
  confinement: Confinement,
  site: string,
  id: string,
): Promise<boolean> {
  const found = await confinement.raw.findRevision(site, id)
  return found !== null && (await entryInside(confinement, site, found.entryId))
}

async function idsInside(
  confinement: Confinement,
  site: string,
  ids: readonly string[],
): Promise<ReadonlySet<string>> {
  if (ids.length === 0) return new Set()
  const found = await confinement.raw.findSummaries(site, [...new Set(ids)], 'head')
  return new Set(kept(confinement, found).map((view) => view.entry.id))
}

function placeOf(entry: {
  readonly slug: string
  readonly parent?: { readonly slugPath: string } | null
}): string {
  return entry.parent == null ? entry.slug : `${entry.parent.slugPath}/${entry.slug}`
}

function placing(confinement: Confinement, collection: string, slugPath: string): void {
  if (!collectionIn(confinement.bound, collection) || !pathIn(confinement.bound, slugPath)) {
    throw outsideBound(confinement.bound)
  }
}

async function unnamed<Result>(
  confinement: Confinement,
  site: string,
  result: Result,
): Promise<Result> {
  const answer: unknown = result
  if (typeof answer !== 'object' || answer === null) return result
  const outcome = Reflect.get(answer, 'outcome')
  if (outcome === 'taken') {
    const by = String(Reflect.get(answer, 'by'))
    if (by !== '' && (await entryInside(confinement, site, by))) return result
    const taken: WriteRefusal = {
      outcome: 'taken',
      field: Reflect.get(answer, 'field') === 'translationGroup' ? 'translationGroup' : 'slug',
      by: '',
    }
    return { ...answer, ...taken } as Result
  }
  if (outcome === 'in_trash') {
    const view: EntryView = Reflect.get(answer, 'view')
    if (inside(confinement, { ...view.entry })) return result
    const taken: WriteRefusal = { outcome: 'taken', field: 'slug', by: '' }
    return taken as Result
  }
  return result
}

function lookupOf(confinement: Confinement, lookup: EntryLookup): EntryLookup {
  const { bound } = confinement
  return {
    lookupMany: async (refs) =>
      (await lookup.lookupMany(refs)).map((facts, index) => {
        const ref = refs[index]
        if (facts === null || ref === undefined) return facts
        const place = facts.slugPath
        if (
          collectionIn(bound, ref.collection) &&
          place !== undefined &&
          inside(confinement, { id: facts.id, collection: ref.collection, slugPath: place })
        ) {
          return facts
        }
        return { id: '', status: 'published', translationGroup: null }
      }),
    translations: async (collection, group) =>
      (await lookup.translations(collection, group)).filter(
        (member) =>
          member.slugPath !== undefined &&
          inside(confinement, { id: member.id, collection, slugPath: member.slugPath }),
      ),
  }
}

const RULES: Rules = {
  within: (store, confinement) => (operation) =>
    confinedStore(store.within(operation), confinement),
  findOperation: (store, confinement) => async (site, ref) => {
    const found = await store.findOperation(site, ref)
    return found?.grant === confinement.bound.grant ? found : null
  },
  listOperations: (store, confinement) => async (site, query) =>
    (await store.listOperations(site, { ...query, grant: confinement.bound.grant })).filter(
      (record) => record.grant === confinement.bound.grant,
    ),
  settleOperation: 'refused',
  copyProgress: 'refused',
  cancelJob: 'refused',
  recordGrant: 'refused',
  revokeGrant: 'refused',
  listGrants: (store, confinement) => async (site, query) =>
    (await store.listGrants(site, query)).filter((grant) => grant.id === confinement.bound.grant),
  recordEvidence: 'refused',
  listEvidence: 'refused',
  evidenceTally: (store, confinement) => async (site, changeset, current, only) => {
    await ownChangeset(confinement, site, changeset)
    return store.evidenceTally(site, changeset, current, only)
  },
  changesetContributors: (store, confinement) => async (site, changeset) => {
    await ownChangeset(confinement, site, changeset)
    return store.changesetContributors(site, changeset)
  },
  findEntry: (store, confinement) => async (site, ref, view) => {
    await viewed(confinement, site, view)
    return one(confinement, await store.findEntry(site, ref, view))
  },
  findEntryById: (store, confinement) => async (site, id, view) => {
    await viewed(confinement, site, view)
    return one(confinement, await store.findEntryById(site, id, view))
  },
  listEntries: (store, confinement) => async (site, query) => {
    await viewed(confinement, site, query.view)
    if (!collectionIn(confinement.bound, query.collection)) return { entries: [], nextCursor: null }
    const { paths } = confinement.bound
    return store.listEntries(site, { ...query, ...(paths === null ? {} : { paths }) })
  },
  searchEntries: (store, confinement) => async (site, query) => {
    const { collections, paths } = confinement.bound
    const asked =
      collections === null
        ? query.collections
        : (query.collections ?? collections).filter((name) => collectionIn(confinement.bound, name))
    if (asked?.length === 0) return []
    return store.searchEntries(site, {
      ...query,
      ...(asked === undefined ? {} : { collections: asked }),
      ...(paths === null ? {} : { paths }),
    })
  },
  findSummaries: (store, confinement) => async (site, ids, view) => {
    await viewed(confinement, site, view)
    return kept(confinement, await store.findSummaries(site, ids, view))
  },
  referrers: (store, confinement) => async (site, needles) => {
    const found = await store.referrers(site, needles)
    const shown = await idsInside(
      confinement,
      site,
      found.map((referrer) => referrer.id),
    )
    return found.filter((referrer) => shown.has(referrer.id))
  },
  childrenOf: (store, confinement) => async (site, ref, view) => {
    await viewed(confinement, site, view)
    return kept(confinement, await store.childrenOf(site, ref, view))
  },
  descendantsOf: (store, confinement) => async (site, ref) =>
    (await store.descendantsOf(site, ref)).filter((node) => inside(confinement, node)),
  summariesBySlug: (store, confinement) => async (site, ref, slugs, view) => {
    await viewed(confinement, site, view)
    return kept(confinement, await store.summariesBySlug(site, ref, slugs, view))
  },
  deepestDepth: (store) => (site, collection) => store.deepestDepth(site, collection),
  redirectOf: (store, confinement) => async (site, ref) => {
    const found = await store.redirectOf(site, ref)
    return found !== null && (await entryInside(confinement, site, found.entryId)) ? found : null
  },
  alternatesOf: (store, confinement) => async (site, query) => {
    const { page } = query
    const named =
      'entryId' in page
        ? await entryInside(confinement, site, page.entryId)
        : pathIn(confinement.bound, 'slugPath' in page ? page.slugPath : page.slug)
    if (!named) return []
    return (await store.alternatesOf(site, query)).filter((one) =>
      entryWithin(confinement.bound, one),
    )
  },
  menuTargets: (store, confinement) => async (site, query, view) => {
    await viewed(confinement, site, view)
    return (await store.menuTargets(site, query, view)).filter((row) =>
      inside(confinement, row.target.entry),
    )
  },
  layoutNames: (store, confinement) => async (site, query, view) => {
    await viewed(confinement, site, view)
    const rows = await store.layoutNames(site, query, view)
    const shown = await idsInside(
      confinement,
      site,
      rows.map((row) => row.id),
    )
    return rows.filter((row) => shown.has(row.id))
  },
  blocksOf: (store, confinement) => async (site, revision) =>
    (await revisionInside(confinement, site, revision)) ? store.blocksOf(site, revision) : [],
  blockUses: 'refused',
  assetUsages: 'refused',
  linkedPages: (store, confinement) => async (site, query) =>
    (await store.linkedPages(site, query)).filter((page) => entryWithin(confinement.bound, page)),
  relatedOf: (store, confinement) => async (site, entry) => {
    if (!(await entryInside(confinement, site, entry))) return []
    const related = await store.relatedOf(site, entry)
    const shown = await idsInside(
      confinement,
      site,
      related.map((one) => one.id),
    )
    return related.filter((one) => shown.has(one.id))
  },
  listTranslations: (store, confinement) => async (site, collection, group, view) => {
    await viewed(confinement, site, view)
    return kept(confinement, await store.listTranslations(site, collection, group, view))
  },
  lookup: (store, confinement) => (site, changeset) => {
    const lookup = store.lookup(site, changeset)
    if (changeset === undefined || changeset === null) return lookupOf(confinement, lookup)
    return {
      lookupMany: async (refs) => {
        await ownChangeset(confinement, site, changeset)
        return lookupOf(confinement, lookup).lookupMany(refs)
      },
      translations: async (collection, group) => {
        await ownChangeset(confinement, site, changeset)
        return lookupOf(confinement, lookup).translations(collection, group)
      },
    }
  },
  lastPublication: (store, confinement) => async (site, entry) =>
    (await entryInside(confinement, site, entry)) ? store.lastPublication(site, entry) : null,
  publishedAs: (store, confinement) => async (site, revision) => {
    if (!(await revisionInside(confinement, site, revision))) {
      return { release: null, schemaVersion: null }
    }
    return store.publishedAs(site, revision)
  },
  listRevisions: (store, confinement) => async (site, entry, limit, cursor) =>
    (await entryInside(confinement, site, entry))
      ? store.listRevisions(site, entry, limit, cursor)
      : [],
  translationStates: (store, confinement) => async (site, revisions, against) => {
    if (typeof against === 'object') await ownChangeset(confinement, site, against.changeset)
    return store.translationStates(site, revisions, against)
  },
  unitsOf: (store, confinement) => async (site, revision) =>
    (await revisionInside(confinement, site, revision)) ? store.unitsOf(site, revision) : null,
  findRevision: (store, confinement) => async (site, id) => {
    const found = await store.findRevision(site, id)
    return found !== null && (await entryInside(confinement, site, found.entryId)) ? found : null
  },
  createEntry: (store, confinement) => async (site, entry) => {
    placing(confinement, entry.collection, placeOf(entry))
    return unnamed(confinement, site, await store.createEntry(site, entry))
  },
  trashEntry: 'refused',
  restoreEntry: 'refused',
  appendRevision: (store, confinement) => async (site, write) => {
    if (!(await entryInside(confinement, site, write.entryId))) return { outcome: 'not_found' }
    return unnamed(confinement, site, await store.appendRevision(site, write))
  },
  publish: 'refused',
  publishGroup: 'refused',
  schedule: 'refused',
  scheduleGroup: 'refused',
  groupSchedules: 'refused',
  dueSchedules: 'refused',
  cancelSchedule: 'refused',
  moveEntry: (store, confinement) => async (site, write) => {
    const found = await confinement.raw.findEntryById(site, write.entryId, 'head')
    if (found === null || !inside(confinement, found.entry)) return { outcome: 'not_found' }
    placing(confinement, found.entry.collection, write.slugPath)
    return unnamed(confinement, site, await store.moveEntry(site, write))
  },
  listRedirects: 'refused',
  createChangeset: (store) => (site, write) => store.createChangeset(site, write),
  findChangeset: (_store, confinement) => (site, id) => covered(confinement, site, id),
  listChangesets: (store, confinement) => async (site, query) => {
    const { agent, collections, paths } = confinement.bound
    return (
      await store.listChangesets(site, { ...query, covered: { agent, collections, paths } })
    ).filter((changeset) => changeset.createdBy === agent)
  },
  productionBase: (store) => (site) => store.productionBase(site),
  activateChangeset: 'refused',
  listReleases: 'refused',
  findRelease: 'refused',
  rollbackPlan: 'refused',
  rollbackRelease: 'refused',
  restoreEdition: 'refused',
  scheduleActivation: 'refused',
  cancelActivation: (store, confinement) => async (site, changeset, generation) => {
    await ownChangeset(confinement, site, changeset)
    return store.cancelActivation(site, changeset, generation)
  },
  scheduledActivation: (store, confinement) => async (site, changeset) => {
    if ((await covered(confinement, site, changeset)) === null) return null
    return store.scheduledActivation(site, changeset)
  },
  dueActivations: 'refused',
  failActivation: 'refused',
  abandonChangeset: (store, confinement) => async (site, id) => {
    if ((await covered(confinement, site, id)) === null) return null
    return wrote(confinement, id, await store.abandonChangeset(site, id))
  },
  findChangesetReview: (store, confinement) => async (site, id) => {
    const found = await store.findChangesetReview(site, id)
    if (found === null || (await covered(confinement, site, found.changeset)) === null) return null
    return found
  },
  pendingChangesetReview: (store, confinement) => async (site, changeset) => {
    if ((await covered(confinement, site, changeset)) === null) return null
    return store.pendingChangesetReview(site, changeset)
  },
  lastChangesetDecision: (store, confinement) => async (site, changeset) => {
    if ((await covered(confinement, site, changeset)) === null) return null
    return store.lastChangesetDecision(site, changeset)
  },
  requestChangesetReview: (store, confinement) => async (site, write) => {
    await ownChangeset(confinement, site, write.changeset)
    return wrote(confinement, write.changeset, await store.requestChangesetReview(site, write))
  },
  decideChangesetReview: 'refused',
  findEntryIn: (store, confinement) => async (site, changeset, ref) => {
    if ((await covered(confinement, site, changeset)) === null) return null
    const found = await store.findEntryIn(site, changeset, ref)
    return found !== null && viewInside(confinement, found) ? found : null
  },
  findEntryByIdIn: (store, confinement) => async (site, changeset, id) => {
    if ((await covered(confinement, site, changeset)) === null) return null
    const found = await store.findEntryByIdIn(site, changeset, id)
    return found !== null && viewInside(confinement, found) ? found : null
  },
  changesetItems: (store, confinement) => async (site, changeset) => {
    if ((await covered(confinement, site, changeset)) === null) return []
    const items = await store.changesetItems(site, changeset)
    if (!items.every((view) => viewInside(confinement, view))) throw moved()
    return items
  },
  changesetDefinition: (store, confinement) => async (site, changeset) => {
    const own = changeset !== null && (await covered(confinement, site, changeset)) !== null
    return store.changesetDefinition(site, own ? changeset : null)
  },
  definitionCeiling: 'refused',
  writeDefinition: 'refused',
  unmatchedPages: 'refused',
  compareEditions: 'refused',
  recordDefinitionChanges: 'refused',
  rebaseIn: (store, confinement) => async (site, changeset, write) => {
    await ownChangeset(confinement, site, changeset)
    return wrote(confinement, changeset, await store.rebaseIn(site, changeset, write))
  },
  portSource: (store, confinement) => async (site, revision, changeset) => {
    if ((await covered(confinement, site, changeset)) === null) return null
    return (await portInside(confinement, site, revision, changeset))
      ? store.portSource(site, revision, changeset)
      : null
  },
  pagesOf: 'refused',
  migrateBlocksIn: 'refused',
  portIn: (store, confinement) => async (site, changeset, write) => {
    await ownChangeset(confinement, site, changeset)
    for (const item of write.items) {
      if (!(await entryInside(confinement, site, item.entryId)))
        throw outsideBound(confinement.bound)
    }
    return wrote(confinement, changeset, await store.portIn(site, changeset, write))
  },
  createEntryIn: (store, confinement) => async (site, changeset, entry) => {
    await ownChangeset(confinement, site, changeset)
    placing(confinement, entry.collection, placeOf(entry))
    return wrote(
      confinement,
      changeset,
      await unnamed(confinement, site, await store.createEntryIn(site, changeset, entry)),
    )
  },
  reviseIn: (store, confinement) => async (site, changeset, write) => {
    await ownChangeset(confinement, site, changeset)
    if (!(await entryInside(confinement, site, write.entryId))) return { outcome: 'not_found' }
    return wrote(
      confinement,
      changeset,
      await unnamed(confinement, site, await store.reviseIn(site, changeset, write)),
    )
  },
  moveIn: (store, confinement) => async (site, changeset, write) => {
    await ownChangeset(confinement, site, changeset)
    const found = await confinement.raw.findEntryByIdIn(site, changeset, write.entryId)
    const live = found ?? (await confinement.raw.findEntryById(site, write.entryId, 'head'))
    if (live === null || !inside(confinement, live.entry)) return { outcome: 'not_found' }
    placing(confinement, live.entry.collection, write.slugPath)
    return wrote(
      confinement,
      changeset,
      await unnamed(confinement, site, await store.moveIn(site, changeset, write)),
    )
  },
  unpublishIn: (store, confinement) => async (site, changeset, entry) => {
    await ownChangeset(confinement, site, changeset)
    if (!(await entryInside(confinement, site, entry))) return { outcome: 'not_found' }
    return wrote(confinement, changeset, await store.unpublishIn(site, changeset, entry))
  },
  childrenIn: (store, confinement) => async (site, changeset, parent) => {
    if ((await covered(confinement, site, changeset)) === null) return []
    return (await store.childrenIn(site, changeset, parent)).filter((view) =>
      viewInside(confinement, view),
    )
  },
  scheduleUnpublish: 'refused',
  cancelUnpublish: 'refused',
  unpublishOf: (store, confinement) => async (site, entry) =>
    (await entryInside(confinement, site, entry)) ? store.unpublishOf(site, entry) : null,
  dueUnpublishes: 'refused',
  requestReview: (store, confinement) => async (site, write) => {
    for (const item of write.items) {
      if (!(await entryInside(confinement, site, item.entryId))) {
        return { outcome: 'not_found', entryId: item.entryId }
      }
    }
    return store.requestReview(site, write)
  },
  reviewItems: (store, confinement) => async (site, reviews) => {
    const items = await store.reviewItems(site, reviews)
    const shown = await idsInside(
      confinement,
      site,
      [...items.values()].flat().map((item) => item.entryId),
    )
    return new Map(
      [...items].filter(([, members]) => members.every((item) => shown.has(item.entryId))),
    )
  },
  revisionMarkdown: (store, confinement) => async (site, ids) => {
    const shown: string[] = []
    for (const id of ids) if (await revisionInside(confinement, site, id)) shown.push(id)
    return store.revisionMarkdown(site, shown)
  },
  approveReview: 'refused',
  findReview: (store, confinement) => async (site, id) => {
    const found = await store.findReview(site, id)
    if (found === null) return null
    const items = (await store.reviewItems(site, [id])).get(id) ?? []
    const shown = await idsInside(confinement, site, [
      found.entryId,
      ...items.map((item) => item.entryId),
    ])
    return shown.has(found.entryId) && items.every((item) => shown.has(item.entryId)) ? found : null
  },
  listReviews: 'refused',
  commentReview: 'refused',
  reviewComments: 'refused',
  reviewAgentRuns: 'refused',
  markAgentRun: 'refused',
  requestChanges: 'refused',
  rejectReview: 'refused',
  unpublish: 'refused',
}

function refusedFor(confinement: Confinement): () => never {
  return () => {
    throw outsideBound(confinement.bound)
  }
}

function confinedStore(store: ContentStore, confinement: Confinement): ContentStore {
  const built: Record<string, unknown> = {}
  for (const [name, rule] of Object.entries(RULES)) {
    built[name] = rule === 'refused' ? refusedFor(confinement) : rule(store, confinement)
  }
  return built as unknown as ContentStore
}

export function confine(store: ContentStore, bound: Bound): ContentStore {
  return confinedStore(store, {
    bound,
    raw: store,
    entries: new Set(),
    changesets: new Map(),
  })
}

export function confinedRules(): Readonly<Record<string, 'refused' | 'confined'>> {
  return Object.fromEntries(
    Object.entries(RULES).map(([name, rule]) => [
      name,
      rule === 'refused' ? 'refused' : 'confined',
    ]),
  )
}
