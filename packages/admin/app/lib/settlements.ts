import { reactive } from 'vue'
import type { ItemConflict } from './changesets.ts'
import { textOf, unitKey, type UnitPick } from './conflicts.ts'

export interface HeldPick {
  readonly pick: UnitPick
  readonly against: string
  readonly text?: string
}

export type Held = Readonly<Record<string, HeldPick>>

const settlements = reactive(new Map<string, Held>())

export function settlementKey(changeset: string, item: string, port: boolean): string {
  return `${changeset}:${item}:${port ? 'port' : 'merge'}`
}

function against(conflict: ItemConflict): string {
  return JSON.stringify(conflict)
}

export function heldFor(key: string): Held {
  return settlements.get(key) ?? {}
}

export function picked(key: string, conflict: ItemConflict, pick: UnitPick, text?: string): void {
  const held = heldFor(key)
  const unit = unitKey(conflict)
  const was = held[unit]
  const kept = was?.against === against(conflict) ? was.text : undefined
  const edited = text ?? kept ?? (pick === 'edit' ? textOf(conflict, 'ours') : undefined)
  settlements.set(key, {
    ...held,
    [unit]: {
      pick,
      against: against(conflict),
      ...(edited === undefined ? {} : { text: edited }),
    },
  })
}

export function forget(key: string): void {
  settlements.delete(key)
}

export function keptPicks(
  held: Held,
  conflicts: readonly ItemConflict[],
): { readonly picks: Record<string, UnitPick>; readonly texts: Record<string, string> } {
  const picks: Record<string, UnitPick> = {}
  const texts: Record<string, string> = {}
  for (const conflict of conflicts) {
    const unit = unitKey(conflict)
    const one = held[unit]
    if (one === undefined || one.against !== against(conflict)) continue
    picks[unit] = one.pick
    if (one.text !== undefined) texts[unit] = one.text
  }
  return { picks, texts }
}
