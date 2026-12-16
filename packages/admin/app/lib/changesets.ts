import type { Input, Output } from './api.ts'

export type ChangesetRead = Output<'get_changeset'>

export type ChangesetItemSummary = NonNullable<ChangesetRead['items']>[number]

export type ChangesetAction =
  | 'rebase'
  | 'requestReview'
  | 'approve'
  | 'requestChanges'
  | 'activate'
  | 'schedule'
  | 'cancelSchedule'
  | 'abandon'

export type Off = 'scope' | 'signIn' | 'empty' | 'void'

export interface Person {
  readonly scopes: readonly string[]
  readonly signIn: string | null
  readonly decideWith: readonly string[] | null
}

export interface Allowed {
  readonly action: ChangesetAction
  readonly off: Off | null
}

export function signedInToDecide(person: Person): boolean {
  return person.decideWith === null || person.decideWith.includes(person.signIn ?? '')
}

function decides(person: Person): Off | null {
  if (!person.scopes.includes('content:publish')) return 'scope'
  return signedInToDecide(person) ? null : 'signIn'
}

export function actionsOf(read: ChangesetRead, person: Person): readonly Allowed[] {
  const { changeset, review, approval, scheduled, total } = read
  if (changeset?.status !== 'open') return []
  const writes = person.scopes.includes('content:write') ? null : 'scope'
  const allowed: Allowed[] = []
  if (read.items?.some((item) => item.stale) === true) {
    allowed.push({ action: 'rebase', off: writes })
  }
  if (review !== null && review !== undefined) {
    allowed.push({ action: 'approve', off: decides(person) })
    allowed.push({
      action: 'requestChanges',
      off: person.scopes.includes('content:publish') ? null : 'scope',
    })
  } else if (approval?.status !== 'valid') {
    allowed.push({
      action: 'requestReview',
      off:
        writes ??
        ((total ?? 0) + (read.versions?.length ?? 0) + (read.menus?.length ?? 0) === 0
          ? 'empty'
          : null),
    })
  }
  if (approval !== null && approval !== undefined) {
    const off = approval.status === 'void' ? 'void' : decides(person)
    allowed.push({ action: 'activate', off }, { action: 'schedule', off })
  }
  if (scheduled !== null && scheduled !== undefined) {
    allowed.push({ action: 'cancelSchedule', off: decides(person) })
  }
  allowed.push({ action: 'abandon', off: writes })
  return allowed
}

export type VersionChange = NonNullable<ChangesetRead['versions']>[number]

type VersionField = NonNullable<VersionChange['field']>

export interface VersionTexts {
  readonly aliasMove: (
    collection: string,
    alias: string,
    from: string | null,
    to: string | null,
  ) => string
  readonly versionField: Readonly<Record<VersionField, string>>
  readonly versionState: (
    collection: string,
    version: string,
    field: string,
    from: string,
    to: string,
  ) => string
}

function shownValue(value: unknown): string {
  if (value === null || value === undefined) return '—'
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : JSON.stringify(value)
}

export function versionChangeText(change: VersionChange, text: VersionTexts): string {
  if (change.alias !== undefined) {
    return text.aliasMove(
      change.collection,
      change.alias,
      typeof change.was === 'string' ? change.was : null,
      change.contentVersion,
    )
  }
  return text.versionState(
    change.collection,
    change.contentVersion ?? '',
    change.field === undefined ? '' : text.versionField[change.field],
    shownValue(change.was),
    shownValue(change.value),
  )
}

export type MenuChange = NonNullable<ChangesetRead['menus']>[number]

export interface MenuTexts {
  readonly menuChange: Readonly<
    Record<MenuChange['change'], (name: string, revision: number | null) => string>
  >
}

export function menuChangeText(change: MenuChange, text: MenuTexts): string {
  return text.menuChange[change.change](change.name, change.revision)
}

export type LayoutWarnings = Pick<
  Output<'request_review'>,
  'layoutWarnings' | 'layoutWarningsTruncated'
>

export interface LayoutWarningTexts {
  readonly layoutWarned: (count: number, more: boolean) => string
  readonly layoutWarning: (
    entry: string,
    recipe: string,
    field: string | null,
    contentVersion: string | null,
  ) => string
}

export function layoutWarningText(
  answer: LayoutWarnings,
  text: LayoutWarningTexts,
  nameOf: (id: string) => string,
): { readonly title: string; readonly description: string } | null {
  const warnings = answer.layoutWarnings ?? []
  if (warnings.length === 0) return null
  return {
    title: text.layoutWarned(warnings.length, answer.layoutWarningsTruncated === true),
    description: warnings
      .map((one) =>
        text.layoutWarning(nameOf(one.entry), one.recipe, one.field, one.contentVersion ?? null),
      )
      .join(' '),
  }
}

export type ItemConflict = NonNullable<ChangesetItemSummary['conflicts']>[number]

export type Resolution = NonNullable<Input<'resolve_item'>['resolutions']>[number]

export function scheduledInstant(local: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null
  const at = new Date(local)
  return Number.isNaN(at.getTime()) ? null : at.toISOString()
}

export function undoneBy<Release extends { readonly id: string }>(
  releases: readonly Release[],
  target: string,
): readonly Release[] {
  const at = releases.findIndex((release) => release.id === target)
  return at === -1 ? [] : releases.slice(0, at)
}

export type ReleaseChange = NonNullable<Output<'get_release'>['changes']>[number]

export interface ChangeText {
  readonly key: 'entry' | 'gone' | 'redirect'
  readonly name: string
  readonly at: string
}

export function changeText(change: ReleaseChange): ChangeText {
  const { entry, path } = change
  if (change.subject === 'redirect') {
    return {
      key: 'redirect',
      name: path ?? change.id,
      at: entry === null ? change.entryId : (entry.title ?? entry.slugPath),
    }
  }
  if (entry === null) return { key: 'gone', name: path ?? change.entryId, at: '' }
  return {
    key: 'entry',
    name: entry.title ?? entry.slugPath,
    at: `${entry.collection}/${entry.locale}/${entry.slugPath}`,
  }
}
