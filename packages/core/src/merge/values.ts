import type { MergeRule } from '../config/fields.ts'
import { canonicalJson } from '../contracts/hash.ts'
import type { FieldConflict } from './types.ts'

export type Settled<T> = { readonly ok: true; readonly value: T } | { readonly ok: false }

const UNSETTLED = { ok: false } as const

export function valueKey(value: unknown): string {
  return value === undefined ? '' : canonicalJson(value)
}

export function threeWay<T>(base: T, ours: T, theirs: T, key: (value: T) => string): Settled<T> {
  const [baseKey, oursKey, theirsKey] = [key(base), key(ours), key(theirs)]
  if (oursKey === theirsKey || theirsKey === baseKey) return { ok: true, value: ours }
  if (oursKey === baseKey) return { ok: true, value: theirs }
  return UNSETTLED
}

function unionOf(base: unknown, ours: unknown, theirs: unknown): Settled<unknown> {
  if (!Array.isArray(ours) || !Array.isArray(theirs)) return UNSETTLED
  const keysOf = (items: readonly unknown[]) => new Set(items.map(canonicalJson))
  const [baseKeys, oursKeys, theirsKeys] = [
    keysOf(Array.isArray(base) ? base : []),
    keysOf(ours),
    keysOf(theirs),
  ]
  const seen = new Set<string>()
  const value = [...theirs, ...ours].filter((item: unknown) => {
    const key = canonicalJson(item)
    const kept = !baseKeys.has(key) || (oursKeys.has(key) && theirsKeys.has(key))
    if (!kept || seen.has(key)) return false
    seen.add(key)
    return true
  })
  return { ok: true, value }
}

function mergeValue(rule: MergeRule, base: unknown, ours: unknown, theirs: unknown) {
  const baseKey = valueKey(base)
  if (rule === 'conflict' && valueKey(ours) !== baseKey && valueKey(theirs) !== baseKey) {
    return UNSETTLED
  }
  const settled = threeWay(base, ours, theirs, valueKey)
  if (settled.ok || rule === 'value') return settled
  if (rule === 'latest') return { ok: true, value: theirs } as const
  return unionOf(base, ours, theirs)
}

export function mergeFrontmatter(
  base: Readonly<Record<string, unknown>>,
  ours: Readonly<Record<string, unknown>>,
  theirs: Readonly<Record<string, unknown>>,
  rules: Readonly<Record<string, { readonly merge: MergeRule }>>,
  chosen: ReadonlyMap<string, unknown>,
): { readonly frontmatter: Record<string, unknown>; readonly conflicts: FieldConflict[] } {
  const fields = new Set([...Object.keys(ours), ...Object.keys(theirs)])
  const kept: [string, unknown][] = []
  const conflicts: FieldConflict[] = []
  for (const field of fields) {
    const [atBase, atOurs, atTheirs] = [base[field], ours[field], theirs[field]]
    const settled = chosen.has(field)
      ? { ok: true as const, value: chosen.get(field) }
      : mergeValue(rules[field]?.merge ?? 'value', atBase, atOurs, atTheirs)
    if (!settled.ok) {
      conflicts.push({ kind: 'field', field, base: atBase, ours: atOurs, theirs: atTheirs })
    } else if (settled.value !== undefined) {
      kept.push([field, settled.value])
    }
  }
  return { frontmatter: Object.fromEntries(kept), conflicts }
}
