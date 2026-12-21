import {
  childrenViolation,
  HollwareError,
  uniqueTranslationViolation,
  type EntryLookup,
  type Verdict,
} from '@hollware/core'
import type { EntryView, PublishWrite, UnpublishWrite } from '../ports.ts'
import { actorOf } from './actor.ts'
import {
  conflictAt,
  entrySummary,
  refusalVerdict,
  unionViolations,
  verdictView,
  type EntrySummary,
} from './answers.ts'
import { collectionOfEntry } from './collections.ts'
import { judge, sortKeyOf } from './draft.ts'
import { processFor } from './markdown-for.ts'
import { eventFor } from './event.ts'
import { productionBasis } from './layout-basis.ts'
import { menusLinking } from './menu-read.ts'
import { brokenReferrers, unwritten, type Retiring } from './referrers.ts'
import { treeOf } from './tree.ts'
import type { OperationContext } from './types.ts'

export interface Member {
  readonly id: string
  readonly version?: number
  readonly revision?: string | null
}

export interface Checked {
  readonly revision: string
  readonly summary: EntrySummary
  readonly published: string | null
  readonly collection: ReturnType<typeof collectionOfEntry>
  readonly verdict: Verdict
  readonly write: PublishWrite
}

export function warningKey(warning: { readonly contract: string; readonly path: string }): string {
  return JSON.stringify([warning.contract, warning.path])
}

export function distinctMembers<Item extends { readonly id: string }>(
  items: readonly Item[],
): Item[] {
  return items.filter((item, index) => items.findIndex((other) => other.id === item.id) === index)
}

export function refuseOverlap(publish: readonly Member[], unpublish: readonly Member[]): void {
  const both = unpublish.find((member) => publish.some((other) => other.id === member.id))
  if (both !== undefined) {
    throw new HollwareError(
      'invalid_input',
      `The entry ${both.id} is asked to be published and unpublished in the same review.`,
      'Name each entry once: in id or group to publish it, or in unpublish to take it off the site.',
    )
  }
}

export function countedOn(lookup: EntryLookup) {
  const found = new Map<string, { readonly id: string; readonly slugPath: string }>()
  const entries: EntryLookup = {
    lookupMany: async (refs) => {
      const facts = await lookup.lookupMany(refs)
      for (const one of facts) {
        if (one?.status === 'published' && one.slugPath !== undefined) {
          found.set(`${one.id} ${one.slugPath}`, { id: one.id, slugPath: one.slugPath })
        }
      }
      return facts
    },
    translations: (collection, group) => lookup.translations(collection, group),
  }
  return { entries, targets: () => [...found.values()] }
}

export function lookupFor(
  lookup: EntryLookup,
  published: ReadonlySet<string>,
  unpublished: ReadonlySet<string>,
): EntryLookup {
  return {
    lookupMany: async (refs) =>
      (await lookup.lookupMany(refs)).map((facts) => {
        if (facts === null) return null
        if (published.has(facts.id)) return { ...facts, status: 'published' }
        if (unpublished.has(facts.id)) return { ...facts, status: 'draft' }
        return facts
      }),
    translations: (collection, group) => lookup.translations(collection, group),
  }
}

function moved(
  current: { readonly version: number; readonly headRevision: string },
  failedEntry: string,
) {
  return {
    outcome: 'conflict' as const,
    conflict: conflictAt(current.version, current.headRevision),
    failedEntry,
  }
}

export async function checkChangeset(
  context: OperationContext,
  input: {
    readonly publish: readonly Member[]
    readonly unpublish: readonly Member[]
    readonly acknowledgeWarnings: readonly { readonly contract: string; readonly path: string }[]
  },
) {
  const site = context.site.key
  const actor = actorOf(context)
  const now = context.clock.now().toISOString()
  const whole = await productionBasis(context)
  const basis = context.site.families.size ? whole : { version: whole.version }
  const publishing = new Set(input.publish.map(({ id }) => id))
  const leaving = new Set(input.unpublish.map(({ id }) => id))
  const lookup = lookupFor(context.store.lookup(site), publishing, leaving)
  const unpublishes: UnpublishWrite[] = []
  const retiring: Retiring[] = []
  const arriving = new Map<string, EntryView>()
  for (const member of input.unpublish) {
    const found = await context.store.findEntryById(site, member.id, 'head')
    if (found === null) return { outcome: 'not_found' as const, failedEntry: member.id }
    const { entry } = found
    if (
      (member.version !== undefined && entry.version !== member.version) ||
      entry.status !== 'published' ||
      (member.revision !== undefined && entry.publishedRevision !== member.revision)
    ) {
      return moved(entry, member.id)
    }
    const menus = menusLinking(context.site, entry.id)
    if (menus.length > 0) {
      return {
        outcome: 'blocked' as const,
        entry: entrySummary(found),
        failedEntry: member.id,
        menuLinks: menus.map(({ name, item }) => ({ menu: name, item, entry: entry.id })),
      }
    }
    const children = (
      await context.store.childrenOf(
        site,
        { collection: entry.collection, locale: entry.locale, parentId: entry.id },
        'published',
      )
    ).filter((child) => !leaving.has(child.entry.id))
    if (children.length > 0) {
      return {
        outcome: 'blocked' as const,
        entry: entrySummary(found),
        verdict: refusalVerdict('publish', [
          childrenViolation(children.map((child) => child.entry.slug)),
        ]),
        failedEntry: member.id,
      }
    }
    retiring.push({ ...entry, unpublished: true })
    unpublishes.push({
      entryId: entry.id,
      expectedVersion: entry.version,
      actor,
      event: eventFor({
        kind: 'entry.unpublished',
        site: context.site,
        collection: collectionOfEntry(context.site, entry),
        entry,
        slugPath: entry.slugPath,
        at: now,
      }),
      tree: treeOf(context.site, entry.collection, entry.locale),
    })
  }
  const checked: Checked[] = []
  const changing = new Set([...leaving, ...publishing])
  for (const member of input.publish) {
    const found = await context.store.findEntryById(site, member.id, 'head')
    if (found === null) return { outcome: 'not_found' as const, failedEntry: member.id }
    const { entry, revision } = found
    arriving.set(entry.id, { ...found, entry: { ...entry, status: 'published' } })
    if (
      (member.version !== undefined && entry.version !== member.version) ||
      (member.revision !== undefined && entry.headRevision !== member.revision)
    ) {
      return moved(entry, member.id)
    }
    const collection = collectionOfEntry(context.site, entry)
    const summary = entrySummary(found)
    const processed = await processFor(context.site, collection, revision.markdown)
    if (!processed.ok) {
      return {
        outcome: 'blocked' as const,
        entry: summary,
        verdict: refusalVerdict('publish', processed.violations),
        failedEntry: member.id,
      }
    }
    const group = revision.translationGroup
    const rival =
      group === null
        ? undefined
        : checked.find(
            ({ summary: other, published }) =>
              published === group &&
              other.collection === entry.collection &&
              other.locale === entry.locale,
          )
    if (rival !== undefined) {
      const field = collection.translationGroupField ?? 'translationGroup'
      return {
        outcome: 'blocked' as const,
        entry: summary,
        verdict: refusalVerdict('publish', [uniqueTranslationViolation(rival.summary.id, field)]),
        failedEntry: member.id,
      }
    }
    const counted = countedOn(lookup)
    const verdict = await judge(
      context,
      collection,
      { locale: entry.locale, slug: entry.slug, entryId: entry.id, slugPath: entry.slugPath },
      processed.value,
      'publish',
      {
        changeset: null,
        entries: counted.entries,
        changing,
        saved: { group: revision.translationGroup, staged: false },
      },
    )
    if (!verdict.ok) {
      return {
        outcome: 'blocked' as const,
        entry: summary,
        verdict: verdictView(verdict),
        failedEntry: member.id,
      }
    }
    checked.push({
      revision: revision.id,
      summary,
      published: group,
      collection,
      verdict,
      write: {
        event: eventFor({
          kind: 'entry.published',
          site: context.site,
          collection,
          entry: { ...entry, translationGroup: revision.translationGroup },
          slugPath: entry.slugPath,
          at: now,
        }),
        entryId: entry.id,
        expectedVersion: entry.version,
        verdict,
        acknowledged: verdict.warnings.map(({ contract, path }) => ({ contract, path })),
        actor,
        sortKey: sortKeyOf(collection, processed.value.frontmatter) ?? entry.publishedAt ?? now,
        tree: treeOf(context.site, entry.collection, entry.locale),
        basis,
        place: { slugPath: entry.slugPath, position: entry.position },
        targets: counted.targets(),
      },
    })
  }
  const acknowledged = new Set(input.acknowledgeWarnings.map(warningKey))
  const referrers = await brokenReferrers(context, retiring, lookup, publishing, {
    ...unwritten(context.site, context.site),
    arriving,
  })
  const broken = referrers.find(({ verdict }) => !verdict.ok)
  if (broken !== undefined) {
    return {
      outcome: 'blocked' as const,
      entry: checked.find(({ summary }) => summary.id === broken.entry.id)?.summary ?? broken.entry,
      verdict: broken.verdict,
      failedEntry: broken.entry.id,
    }
  }
  if (referrers.length) {
    const extra = new Map(referrers.map(({ entry, verdict }) => [entry.id, verdict.warnings]))
    for (const [index, item] of checked.entries()) {
      const rendered = extra.get(item.write.entryId)
      if (!rendered?.length) continue
      const warnings = unionViolations(item.verdict.warnings, rendered)
      const verdict = { ...item.verdict, warnings }
      const acknowledged = warnings.map(({ contract, path }) => ({ contract, path }))
      checked[index] = { ...item, verdict, write: { ...item.write, verdict, acknowledged } }
    }
  }
  const judged = [
    ...checked.map(({ summary, verdict }) => ({ entry: summary, verdict })),
    ...referrers.filter(({ entry }) => !publishing.has(entry.id)),
  ]
  const warnings = judged.flatMap(({ verdict }) => verdict.warnings)
  const pending = judged.find(({ verdict }) =>
    verdict.warnings.some((w) => !acknowledged.has(warningKey(w))),
  )
  if (pending)
    return {
      outcome: 'needs_acknowledgement' as const,
      entry: pending.entry,
      failedEntry: pending.entry.id,
      verdict: verdictView({ ...pending.verdict, warnings }),
    }
  return {
    outcome: 'checked' as const,
    checked,
    unpublishes,
    basis: whole,
    acknowledged: warnings.map(({ contract, path }) => ({ contract, path })),
  }
}
