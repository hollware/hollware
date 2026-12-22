import { HollwareError, type MergeConflict, type ResolvedSite } from '@hollware/core'
import type { PortItem, PortSource } from '../ports.ts'
import { entrySummary } from './answers.ts'
import { generationOf } from './generation.ts'
import { requireCollection } from './collections.ts'
import { planPort } from './port-plan.ts'
import { tooLarge } from './rebase.ts'
import type { OperationContext, OperationHandler } from './types.ts'

interface Targets {
  readonly live: ReadonlyMap<string, string>
  readonly archived: string[]
}

function targetsOf(site: ResolvedSite, source: PortSource, keys: readonly string[]): Targets {
  const edition = requireCollection(site, source.collection).edition
  const family = edition === null ? undefined : site.families.get(edition.family)
  if (edition === null || family === undefined) {
    throw new HollwareError(
      'invalid_input',
      `The revision belongs to the collection "${source.collection}", which has no versions.`,
      'Port a revision of a collection with versions: describe_site lists them.',
    )
  }
  const live = new Map<string, string>()
  const archived: string[] = []
  const ready = family.versions.flatMap((name) => {
    const one = site.collections.get(name)?.edition
    return one === undefined || one === null || one.state !== 'ready' ? [] : [{ name, ...one }]
  })
  for (const key of new Set(keys)) {
    if (key === edition.key) {
      throw new HollwareError(
        'invalid_input',
        `The revision is of the version ${JSON.stringify(key)} already.`,
        'Name in to the other versions the change goes to.',
      )
    }
    if (family.aliases.has(key)) {
      throw new HollwareError(
        'invalid_input',
        `${JSON.stringify(key)} is an alias of a version, and aliases resolve only on reads.`,
        `Pass the keys of versions: ${ready.map((one) => JSON.stringify(one.key)).join(', ')}.`,
      )
    }
    const target = ready.find((one) => one.key === key)
    if (target === undefined) {
      throw new HollwareError(
        'unknown_content_version',
        `The collection "${edition.family}" has no version ${JSON.stringify(key)}.`,
        `Pass the keys of its versions: ${ready.map((one) => JSON.stringify(one.key)).join(', ')}.`,
      )
    }
    if (target.maintenance === 'archived') archived.push(key)
    else live.set(target.name, key)
  }
  return { live, archived }
}

function waiting(key: string, entry: string): HollwareError {
  return new HollwareError(
    'invalid_input',
    `The page ${entry} of the version ${JSON.stringify(key)} has a port that waits in the ChangeSet.`,
    'Settle it with resolve_item first, then port again.',
  )
}

async function summaries(context: OperationContext, changeset: string, ids: readonly string[]) {
  const views = await Promise.all(
    ids.map((id) => context.store.findEntryByIdIn(context.site.key, changeset, id)),
  )
  return views.flatMap((view) => (view === null ? [] : [entrySummary(view)]))
}

export const portChange: OperationHandler<'port_change'> = async (input, context) => {
  const site = context.site.key
  const generation = await generationOf(context, input.changeset)
  if (generation === null) return { outcome: 'not_found' }
  const { changeset } = generation
  if (changeset.status !== 'open') return { outcome: 'not_open', changeset }
  const source = await context.store.portSource(site, input.revision, input.changeset)
  if (source === null) return { outcome: 'not_found', changeset }
  const { live, archived } = targetsOf(context.site, source, input.to)
  const pages = await context.store.pagesOf(site, input.changeset, {
    pageKey: source.pageKey,
    locale: source.locale,
    collections: [...live.keys()],
  })
  const missing: string[] = []
  const items: PortItem[] = []
  const ported: string[] = []
  const unchanged: string[] = []
  const conflicts: { entry: string; conflicts: MergeConflict[] }[] = []
  for (const [name, key] of live) {
    const id = pages.get(name)
    const view =
      id === undefined ? null : await context.store.findEntryByIdIn(site, input.changeset, id)
    if (view === null) {
      missing.push(key)
      continue
    }
    if (view.port !== null) throw waiting(key, view.entry.id)
    const plan = await planPort(context, input.changeset, view, source)
    if (!plan.ok) {
      conflicts.push({ entry: view.entry.id, conflicts: [...plan.conflicts] })
      items.push({
        entryId: view.entry.id,
        expectedVersion: view.entry.version,
        revision: null,
        translationGroup: null,
        port: { base: source.base?.id ?? null, revision: source.revision.id },
      })
    } else if (plan.item.revision === null) {
      unchanged.push(view.entry.id)
    } else {
      ported.push(view.entry.id)
      items.push(plan.item)
    }
  }
  const lists = { missing, archived }
  if (items.length === 0) {
    return {
      outcome: 'unchanged',
      changeset,
      ported: [],
      conflicts: [],
      unchanged: await summaries(context, input.changeset, unchanged),
      ...lists,
    }
  }
  const written = await context.store.portIn(site, input.changeset, {
    generation: changeset.generation,
    items,
  })
  if (written.outcome === 'too_large') {
    throw tooLarge(written.entryId, written.bytes, written.limit)
  }
  if (written.outcome !== 'ported') return { outcome: written.outcome, changeset }
  const now = await summaries(context, input.changeset, [
    ...ported,
    ...conflicts.map((one) => one.entry),
  ])
  const byId = new Map(now.map((summary) => [summary.id, summary]))
  return {
    outcome: 'ported',
    changeset: (await context.store.findChangeset(site, input.changeset)) ?? changeset,
    ported: ported.flatMap((id) => byId.get(id) ?? []),
    conflicts: conflicts.flatMap((one) => {
      const entry = byId.get(one.entry)
      return entry === undefined ? [] : [{ entry, conflicts: one.conflicts }]
    }),
    unchanged: await summaries(context, input.changeset, unchanged),
    ...lists,
  }
}
