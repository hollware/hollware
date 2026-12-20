import { unifiedDiff, uniqueTranslationViolation } from '@hollware/core'
import type { ChangesetEntryView } from '../ports.ts'
import { entrySummary, refusalVerdict, type VerdictOutput, verdictView } from './answers.ts'
import { judge } from './draft.ts'
import { processFor } from './markdown-for.ts'
import type { OperationContext } from './types.ts'

type Change = 'created' | 'edited' | 'moved' | 'unpublished'

function changesOf(view: ChangesetEntryView): Change[] {
  return [
    ...(view.born ? ['created' as const] : view.revised ? ['edited' as const] : []),
    ...(view.movedFrom === null ? [] : ['moved' as const]),
    ...(view.unpublish ? ['unpublished' as const] : []),
  ]
}

async function verdictOf(
  context: OperationContext,
  changeset: string,
  view: ChangesetEntryView,
  markdown: string,
) {
  const collection = context.site.collections.get(view.entry.collection)
  if (collection === undefined) return null
  const processed = await processFor(context.site, collection, markdown)
  if (!processed.ok) return refusalVerdict('publish', processed.violations)
  const group = view.revised ? view.entry.translationGroup : null
  const verdict = await judge(
    context,
    collection,
    {
      locale: view.entry.locale,
      slug: view.entry.slug,
      entryId: view.entry.id,
      slugPath: view.entry.slugPath,
    },
    processed.value,
    'publish',
    {
      changeset,
      saved: { group, staged: view.revised },
    },
  )
  return verdictView(verdict)
}

async function draftVerdict(
  context: OperationContext,
  changeset: string,
  { entry }: ChangesetEntryView,
) {
  const { collection, locale, translationGroup } = entry
  if (translationGroup === null) return null
  const place = { collection, locale, translationGroup, except: entry.id }
  const holder = await context.store.holderOfGroup(context.site.key, changeset, place)
  if (holder === null) return null
  const field = context.site.collections.get(collection)?.translationGroupField
  return refusalVerdict('publish', [
    uniqueTranslationViolation(holder, field ?? 'translationGroup'),
  ])
}

function layoutsHeld(verdict: VerdictOutput | null): VerdictOutput | null {
  if (verdict === null) return null
  const held = verdict.errors.filter((one) => one.contract === 'layout-exists')
  if (held.length === 0) return verdict
  const errors = verdict.errors.filter((one) => one.contract !== 'layout-exists')
  return {
    ...verdict,
    ok: errors.length === 0,
    errors,
    warnings: [
      ...verdict.warnings,
      ...held.map((one) => ({ ...one, severity: 'warning' as const })),
    ],
  }
}

function checksOf(
  verdict: { readonly errors: readonly unknown[]; readonly warnings: readonly unknown[] } | null,
) {
  return verdict === null
    ? null
    : { errors: verdict.errors.length, warnings: verdict.warnings.length }
}

export async function itemsAnswer(
  context: OperationContext,
  changeset: string,
  items: readonly ChangesetEntryView[],
) {
  const site = context.site.key
  const production = await context.store.findSummaries(
    site,
    items.map((item) => item.entry.id),
    'head',
  )
  const publishedRevision = new Map(
    production.flatMap((view) =>
      view.entry.publishedRevision === null ? [] : [[view.entry.id, view.entry.publishedRevision]],
    ),
  )
  const place = new Map(production.map((view) => [view.entry.id, view.entry.slugPath]))
  const markdown = await context.store.revisionMarkdown(site, [...publishedRevision.values()])
  return Promise.all(
    items.map(async (item) => {
      const revision = publishedRevision.get(item.entry.id)
      const published = revision === undefined ? null : (markdown.get(revision) ?? null)
      const proposed = item.revised ? item.revision.markdown : null
      const live = proposed ?? published ?? item.revision.markdown
      const judged =
        item.unpublish && item.born
          ? await draftVerdict(context, changeset, item)
          : item.unpublish || !(item.revised || published !== null)
            ? null
            : await verdictOf(context, changeset, item, live)
      const verdict = item.born || item.revised ? judged : layoutsHeld(judged)
      return {
        entry: entrySummary(item),
        revision: item.revision.id,
        born: item.born,
        changes: changesOf(item),
        movedFrom: item.movedFrom?.slugPath ?? null,
        stale:
          revision !== undefined &&
          (revision !== item.baseRevision ||
            (item.basePlace !== null && place.get(item.entry.id) !== item.basePlace)),
        checks: checksOf(verdict),
        published,
        proposed,
        diff: proposed === null ? '' : unifiedDiff(published ?? '', proposed),
        verdict,
      }
    }),
  )
}
