import { ApiError } from './api.ts'
import { readFrontmatter } from './frontmatter.ts'

export interface Unit {
  readonly id: string
  readonly heading: string | null
  readonly level: number
  readonly hash: string
}

export interface Units {
  readonly sections?: readonly Unit[] | undefined
  readonly fieldHashes?: Readonly<Record<string, string>> | undefined
}

export interface FieldChange {
  readonly hash: string | null
  readonly value?: unknown
}

export type Change =
  | { readonly op: 'update_draft' }
  | { readonly op: 'update_fields'; readonly fields: Readonly<Record<string, FieldChange>> }
  | {
      readonly op: 'update_section'
      readonly section: string
      readonly hash: string
      readonly markdown: string
    }
  | { readonly op: 'insert_section'; readonly after: string | null; readonly markdown: string }
  | { readonly op: 'delete_section'; readonly section: string; readonly hash: string }
  | {
      readonly op: 'move_section'
      readonly section: string
      readonly hash: string
      readonly after: string | null
    }

const WHOLE: Change = { op: 'update_draft' }

const FENCE = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/

const CODE_FENCE = /^ {0,3}(`{3,}|~{3,})/

const HEADING = /^(#{1,6})(?:[ \t]|$)/

function cutsOf(body: string, deepest: number): number[] {
  const lines = body.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const cuts: number[] = []
  let at = 0
  let fence: string | null = null
  for (const line of lines) {
    const opening = CODE_FENCE.exec(line)?.[1]
    if (opening !== undefined) {
      if (fence === null) fence = opening
      else if (opening.startsWith(fence)) fence = null
    } else if (fence === null && (HEADING.exec(line)?.[1]?.length ?? 7) <= deepest) {
      cuts.push(at)
    }
    at += line.length
  }
  return cuts
}

function headLength(markdown: string): number {
  return FENCE.exec(markdown)?.[0].length ?? 0
}

function split(markdown: string, deepest: number): string[] {
  const body = markdown.slice(headLength(markdown))
  const bounds = [0, ...cutsOf(body, deepest)]
  return bounds
    .map((from, index) => body.slice(from, bounds[index + 1] ?? body.length))
    .filter((piece) => piece !== '')
}

export function headingOffsets(markdown: string, deepest: number): number[] {
  const head = headLength(markdown)
  return cutsOf(markdown.slice(head), deepest).map((at) => at + head)
}

export interface SectionDiff {
  readonly heading: string | null
  readonly change: 'changed' | 'added' | 'removed'
}

function headingOf(piece: string): string | null {
  const line = piece.split('\n', 1)[0] ?? ''
  return HEADING.test(line)
    ? line
        .replace(/^#+/, '')
        .replace(/[ \t#]*\r?$/, '')
        .trim()
    : null
}

export function sectionDiff(before: string, after: string, deepest: number): SectionDiff[] {
  const unpaired = split(before, deepest).map((piece) => ({ piece, heading: headingOf(piece) }))
  const diff: SectionDiff[] = []
  for (const piece of split(after, deepest)) {
    const heading = headingOf(piece)
    const at = unpaired.findIndex((old) => old.heading === heading)
    const old = unpaired[at]
    if (old === undefined) {
      diff.push({ heading, change: 'added' })
      continue
    }
    unpaired.splice(at, 1)
    if (trimmed(old.piece) !== trimmed(piece)) diff.push({ heading, change: 'changed' })
  }
  return [...diff, ...unpaired.map(({ heading }) => ({ heading, change: 'removed' as const }))]
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function fieldsOf(markdown: string): Record<string, unknown> | null {
  return FENCE.test(markdown) ? readFrontmatter(markdown) : {}
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function trimmed(piece: string): string {
  return piece.replace(/\s+$/u, '')
}

function fieldChanges(
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
  hashes: Readonly<Record<string, string>>,
): Record<string, FieldChange> {
  const changes: Record<string, FieldChange> = {}
  for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (same(before[field], after[field])) continue
    const hash = hashes[field] ?? null
    changes[field] = { hash, value: after[field] }
  }
  return changes
}

function anchor(units: readonly Unit[], index: number): string | null {
  return units[index - 1]?.id ?? null
}

function sectionChange(units: readonly Unit[], before: string[], after: string[]): Change {
  const old = before.map(trimmed)
  const next = after.map(trimmed)
  for (const [at, unit] of units.entries()) {
    const others = old.toSpliced(at, 1)
    if (before[at] !== after[at] && same(others, next.toSpliced(at, 1))) {
      return { op: 'update_section', section: unit.id, hash: unit.hash, markdown: after[at] ?? '' }
    }
    if (same(others, next)) {
      return { op: 'delete_section', section: unit.id, hash: unit.hash }
    }
    const to = next.indexOf(old[at] ?? '')
    if (to !== -1 && to !== at && same(next.toSpliced(to, 1), others)) {
      const placed = anchor(units.toSpliced(at, 1), to)
      return { op: 'move_section', section: unit.id, hash: unit.hash, after: placed }
    }
  }
  for (const [at, markdown] of after.entries()) {
    if (same(next.toSpliced(at, 1), old)) {
      return { op: 'insert_section', after: anchor(units, at), markdown }
    }
  }
  return WHOLE
}

export async function changeOf(saved: string, text: string, units: Units): Promise<Change> {
  const { sections, fieldHashes } = units
  if (sections === undefined || fieldHashes === undefined) return WHOLE
  const deepest = Math.max(0, ...sections.map((section) => section.level))
  const before = split(saved, deepest)
  const after = split(text, deepest)
  const hashes = await Promise.all(before.map(sha256))
  const stored = sections.map(({ hash }) => hash)
  if (!same(hashes, stored)) return WHOLE
  const fields = [fieldsOf(saved), fieldsOf(text)] as const
  if (fields[0] === null || fields[1] === null) return WHOLE
  const bodyChanged = !same(before, after)
  const headChanged = !same(fields[0], fields[1])
  if (headChanged && !bodyChanged) {
    return { op: 'update_fields', fields: fieldChanges(fields[0], fields[1], fieldHashes) }
  }
  if (!headChanged && bodyChanged) return sectionChange(sections, before, after)
  return WHOLE
}

export async function sendChange<T>(
  change: Change,
  send: (change: Change) => Promise<T>,
): Promise<T> {
  try {
    return await send(change)
  } catch (error) {
    if (
      change.op === 'update_draft' ||
      !(error instanceof ApiError) ||
      error.code !== 'invalid_input'
    ) {
      throw error
    }
    return send(WHOLE)
  }
}
