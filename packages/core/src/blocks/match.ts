import { sectionSimilarity } from '../sections/match.ts'

export const BLOCK_SIMILARITY = 0.6
export const BLOCK_AMBIGUITY = 0.05

/** A block of the revision before, with the id Hollware holds for it. */
export interface PriorBlock {
  readonly id: string
  readonly name: string
  readonly parent: string | null
  readonly slot: string | null
  readonly hash: string
  readonly text: () => string
}

/** A block of the revision being written; `parent` is an index into the same list. */
export interface NextBlock {
  readonly name: string
  readonly parent: number | null
  readonly slot: string | null
  readonly hash: string
  readonly text: string
}

/** An id an operation names for a block, kept whatever the matcher would say. */
export interface BlockPin {
  readonly index: number
  readonly id: string
}

export type BlockMatchProblem =
  | { readonly kind: 'pin_out_of_range'; readonly index: number; readonly id: string }
  | { readonly kind: 'pin_unknown_id'; readonly index: number; readonly id: string }
  | { readonly kind: 'pin_repeated'; readonly index: number; readonly id: string }
  | { readonly kind: 'pin_other_type'; readonly index: number; readonly id: string }

export type BlockMatchResult =
  | {
      readonly ok: true
      readonly ids: readonly string[]
      readonly kept: readonly string[]
      readonly created: readonly string[]
      readonly deleted: readonly string[]
    }
  | { readonly ok: false; readonly problems: readonly BlockMatchProblem[] }

/** The id of a block: blk_ and 16 hex digits, the same for the same seed and attempt. */
export function blockId(seed: string, attempt: string): string {
  const text = `${seed}:${attempt}`
  let h1 = 0x9e3779b9
  let h2 = 0x85ebca6b
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return `blk_${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`
}

function pinProblems(
  pins: readonly BlockPin[],
  prior: readonly PriorBlock[],
  next: readonly NextBlock[],
): BlockMatchProblem[] {
  const byId = new Map(prior.map((block) => [block.id, block]))
  const indexes = new Set<number>()
  const ids = new Set<string>()
  const problems: BlockMatchProblem[] = []
  for (const { index, id } of pins) {
    const known = byId.get(id)
    if (!Number.isSafeInteger(index) || index < 0 || index >= next.length) {
      problems.push({ kind: 'pin_out_of_range', index, id })
    } else if (known === undefined) {
      problems.push({ kind: 'pin_unknown_id', index, id })
    } else if (indexes.has(index) || ids.has(id)) {
      problems.push({ kind: 'pin_repeated', index, id })
    } else if (known.name !== next[index]?.name) {
      problems.push({ kind: 'pin_other_type', index, id })
    } else {
      indexes.add(index)
      ids.add(id)
    }
  }
  return problems
}

function counts(hashes: readonly string[]): Map<string, number> {
  const counted = new Map<string, number>()
  for (const hash of hashes) counted.set(hash, (counted.get(hash) ?? 0) + 1)
  return counted
}

/**
 * Gives each block of the next revision the id of a block of the one before, or a new one. A pin
 * keeps its id. A block keeps an id only when nothing else could: within the same parent and slot
 * and of the same type, its group unchanged, or its hash unique on both sides, or one similar
 * block with no rival; across parents, only a hash unique in both bodies. Anything else is new.
 */
export function matchBlocks(
  prior: readonly PriorBlock[],
  next: readonly NextBlock[],
  options: { readonly seed: string; readonly pins?: readonly BlockPin[] },
): BlockMatchResult {
  const pins = options.pins ?? []
  const problems = pinProblems(pins, prior, next)
  if (problems.length > 0) return { ok: false, problems }
  const indexOf = new Map<string, number>()
  prior.forEach((block, index) => {
    if (!indexOf.has(block.id)) indexOf.set(block.id, index)
  })
  const owner: (number | undefined)[] = Array.from({ length: next.length })
  const takenIds = new Set<string>()
  const taken = { has: (index: number) => takenIds.has(prior[index]?.id ?? '') }
  const take = (index: number, priorIndex: number) => {
    owner[index] = priorIndex
    takenIds.add(prior[priorIndex]?.id ?? '')
  }
  for (const pin of pins) take(pin.index, indexOf.get(pin.id) ?? -1)
  const priorHashes = counts([
    ...new Map(prior.map((block) => [`${block.id}\u0000${block.hash}`, block.hash])).values(),
  ])
  const nextHashes = counts(next.map((block) => block.hash))
  const parentId = (index: number): string | null => {
    const parent = next[index]?.parent ?? null
    if (parent === null) return null
    const at = owner[parent]
    return at === undefined ? `new:${parent}` : (prior[at]?.id ?? null)
  }
  const keyOf = (name: string, parent: string | null, slot: string | null) =>
    JSON.stringify([name, parent, slot])
  const done = new Set<string>()
  next.forEach((block, index) => {
    const key = keyOf(block.name, parentId(index), block.slot)
    if (done.has(key)) return
    done.add(key)
    const group = next.flatMap((other, at) =>
      owner[at] === undefined && keyOf(other.name, parentId(at), other.slot) === key ? [at] : [],
    )
    const seen = new Set<string>()
    const rivals = prior.flatMap((other, at) => {
      const pair = `${other.id}\u0000${other.hash}`
      if (taken.has(at) || seen.has(pair) || keyOf(other.name, other.parent, other.slot) !== key) {
        return []
      }
      seen.add(pair)
      return [at]
    })
    const same =
      group.length === rivals.length &&
      group.every((at, position) => next[at]?.hash === prior[rivals[position] ?? -1]?.hash)
    if (same) {
      group.forEach((at, position) => take(at, rivals[position] ?? -1))
      return
    }
    const groupHashes = counts(group.map((at) => next[at]?.hash ?? ''))
    const rivalHashes = counts(rivals.map((at) => prior[at]?.hash ?? ''))
    for (const at of group) {
      const hash = next[at]?.hash ?? ''
      if (groupHashes.get(hash) !== 1 || rivalHashes.get(hash) !== 1) continue
      const found = rivals.find((one) => prior[one]?.hash === hash && !taken.has(one))
      if (found !== undefined) take(at, found)
    }
    const pairs: { next: number; prior: number; score: number }[] = []
    for (const at of group) {
      if (owner[at] !== undefined) continue
      for (const one of rivals) {
        if (taken.has(one)) continue
        const score = sectionSimilarity(prior[one]?.text() ?? '', next[at]?.text ?? '')
        if (score >= BLOCK_SIMILARITY) pairs.push({ next: at, prior: one, score })
      }
    }
    pairs.sort((a, b) => b.score - a.score || a.next - b.next || a.prior - b.prior)
    for (const pair of pairs) {
      if (owner[pair.next] !== undefined || taken.has(pair.prior)) continue
      const contested = pairs.some(
        (other) =>
          other !== pair &&
          (other.next === pair.next || other.prior === pair.prior) &&
          owner[other.next] === undefined &&
          !taken.has(other.prior) &&
          other.score > pair.score - BLOCK_AMBIGUITY,
      )
      if (!contested) take(pair.next, pair.prior)
    }
    for (const at of group) {
      const hash = next[at]?.hash ?? ''
      if (owner[at] !== undefined || nextHashes.get(hash) !== 1 || priorHashes.get(hash) !== 1) {
        continue
      }
      const found = prior.findIndex((one) => one.hash === hash)
      if (found !== -1 && !taken.has(found) && prior[found]?.name === next[at]?.name) {
        take(at, found)
      }
    }
  })
  const used = new Set(prior.map((block) => block.id))
  const created: string[] = []
  const ids = owner.map((priorIndex, index) => {
    if (priorIndex !== undefined) return prior[priorIndex]?.id ?? ''
    let id = blockId(options.seed, String(index))
    for (let attempt = 1; used.has(id); attempt++) id = blockId(options.seed, `${index}:${attempt}`)
    used.add(id)
    created.push(id)
    return id
  })
  return {
    ok: true,
    ids,
    kept: ids.filter((id) => indexOf.has(id)),
    created,
    deleted: [...indexOf.keys()].filter((id) => !takenIds.has(id)),
  }
}
