import type { ChangesetItemSummary, ItemConflict, Resolution } from './changesets.ts'

export type Side = 'ours' | 'theirs'

export type Choice = { readonly take: Side } | { readonly edit: string }

export type Settled =
  | { readonly ok: true; readonly resolution: Resolution }
  | { readonly ok: false; readonly reason: 'json' | 'fixed' }

export function unitKey(conflict: ItemConflict): string {
  const { kind } = conflict
  if (kind === 'field') return `field:${conflict.field ?? ''}`
  if (kind === 'section' || kind === 'dependency') return `${kind}:${conflict.id ?? ''}`
  return kind
}

export function sidesOf(conflict: ItemConflict): readonly Side[] {
  return conflict.kind === 'dependency' ? ['ours'] : ['ours', 'theirs']
}

export function editable(conflict: ItemConflict): boolean {
  return conflict.kind === 'field' || conflict.kind === 'section'
}

export function plainText(conflict: ItemConflict): boolean {
  return [conflict.base, conflict.ours, conflict.theirs].every(
    (value) => value === undefined || typeof value === 'string',
  )
}

export function textOf(conflict: ItemConflict, side: Side | 'base'): string {
  const value = conflict[side]
  if (value === undefined) return ''
  if (conflict.kind === 'section') return typeof value === 'string' ? value : ''
  if (typeof value === 'string' && plainText(conflict)) return value
  return JSON.stringify(value, null, 2)
}

export function resolutionOf(conflict: ItemConflict, choice: Choice): Settled {
  const { kind } = conflict
  const field = conflict.field ?? ''
  const id = conflict.id ?? ''
  if ('take' in choice) {
    const { take } = choice
    if (kind === 'field') return { ok: true, resolution: { kind, field, take } }
    if (kind === 'section' || kind === 'dependency') {
      return { ok: true, resolution: { kind, id, take } }
    }
    return { ok: true, resolution: { kind, take } }
  }
  const text = choice.edit
  const empty = text.trim() === ''
  if (kind === 'section') {
    const markdown = empty ? null : text.endsWith('\n') ? text : `${text}\n`
    return { ok: true, resolution: { kind, id, markdown } }
  }
  if (kind !== 'field') return { ok: false, reason: 'fixed' }
  if (empty) return { ok: true, resolution: { kind, field } }
  if (plainText(conflict)) return { ok: true, resolution: { kind, field, value: text } }
  try {
    const value: unknown = JSON.parse(text)
    return { ok: true, resolution: { kind, field, value } }
  } catch {
    return { ok: false, reason: 'json' }
  }
}

export interface Settlement {
  readonly resolutions: readonly Resolution[]
  readonly missing: readonly string[]
  readonly invalid: readonly string[]
}

export function settle(
  conflicts: readonly ItemConflict[],
  choices: ReadonlyMap<string, Choice>,
): Settlement {
  const resolutions: Resolution[] = []
  const missing: string[] = []
  const invalid: string[] = []
  for (const conflict of conflicts) {
    const key = unitKey(conflict)
    const choice = choices.get(key)
    if (choice === undefined) {
      missing.push(key)
      continue
    }
    const settled = resolutionOf(conflict, choice)
    if (settled.ok) resolutions.push(settled.resolution)
    else invalid.push(key)
  }
  return { resolutions, missing, invalid }
}

export type UnitPick = Side | 'edit'

export function picksOf(conflict: ItemConflict): readonly UnitPick[] {
  return editable(conflict) ? [...sidesOf(conflict), 'edit'] : sidesOf(conflict)
}

export function takingAll(
  conflicts: readonly ItemConflict[],
  take: Side,
): Record<string, UnitPick> {
  return Object.fromEntries(
    conflicts.map((conflict) => [
      unitKey(conflict),
      conflict.kind === 'dependency' ? 'ours' : take,
    ]),
  )
}

export function choicesFrom(
  picks: Readonly<Record<string, UnitPick>>,
  texts: Readonly<Record<string, string>>,
): Map<string, Choice> {
  return new Map(
    Object.entries(picks).map(([key, pick]): [string, Choice] => [
      key,
      pick === 'edit' ? { edit: texts[key] ?? '' } : { take: pick },
    ]),
  )
}

export function placeText(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null
  const { slug, parent } = value as { readonly slug?: unknown; readonly parent?: unknown }
  if (typeof slug !== 'string') return null
  return typeof parent === 'string' ? `${parent}/${slug}` : slug
}

export function valueText(value: unknown): string | null {
  if (value === undefined) return null
  if (typeof value === 'string') return value
  return JSON.stringify(value, null, 2)
}

export function sectionTitle(conflict: ItemConflict): string {
  for (const side of [conflict.ours, conflict.theirs, conflict.base]) {
    const heading = /^#{1,6}\s+(.+)$/m.exec(String(side))?.[1]
    if (heading !== undefined) return heading.trim()
  }
  return conflict.id ?? ''
}

export function orderText(value: unknown): string {
  return Array.isArray(value) ? value.map(String).join(' · ') : ''
}

export type SinceApproval = NonNullable<ChangesetItemSummary['sinceApproval']>

export function sinceApprovalCount(
  items: readonly Pick<ChangesetItemSummary, 'sinceApproval'>[],
): Readonly<Record<SinceApproval, number>> | null {
  const count = { same: 0, changed: 0, added: 0 }
  let known = false
  for (const { sinceApproval } of items) {
    if (sinceApproval === undefined) continue
    known = true
    count[sinceApproval] += 1
  }
  return known ? count : null
}

export function shownItems<Item extends Pick<ChangesetItemSummary, 'sinceApproval' | 'stale'>>(
  items: readonly Item[],
  onlyChanged: boolean,
): readonly Item[] {
  return onlyChanged ? items.filter((item) => item.sinceApproval !== 'same' || item.stale) : items
}
