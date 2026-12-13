export const SECTION_SIMILARITY = 0.6
export const SECTION_AMBIGUITY = 0.05

export interface PriorSection {
  readonly id: string
  readonly heading: string | null
  readonly markdown: string
  readonly hash: string
}

export interface NextSection {
  readonly heading: string | null
  readonly markdown: string
  readonly hash: string
}

export interface SectionPin {
  readonly index: number
  readonly id: string
}

export interface MatchSectionsOptions {
  readonly seed: string
  readonly pins?: readonly SectionPin[]
  readonly strict?: boolean
}

export interface SectionAmbiguity {
  readonly index: number
  readonly id: string
  readonly rivalIds: readonly string[]
  readonly rivalIndexes: readonly number[]
}

export type SectionMatchProblem =
  | { readonly kind: 'pin_out_of_range'; readonly index: number; readonly id: string }
  | { readonly kind: 'pin_unknown_id'; readonly index: number; readonly id: string }
  | { readonly kind: 'pin_repeated'; readonly index: number; readonly id: string }
  | ({ readonly kind: 'ambiguous' } & SectionAmbiguity)

export interface SectionMatch {
  readonly ids: readonly string[]
  readonly kept: readonly string[]
  readonly created: readonly string[]
  readonly deleted: readonly string[]
  readonly ambiguous: readonly SectionAmbiguity[]
}

export type SectionMatchResult =
  | ({ readonly ok: true } & SectionMatch)
  | { readonly ok: false; readonly problems: readonly SectionMatchProblem[] }

interface Pair {
  readonly next: number
  readonly prior: number
  readonly score: number
}

function normalHeading(heading: string | null): string | null {
  return heading === null ? null : heading.trim().replace(/\s+/gu, ' ').toLowerCase()
}

function tokensOf(markdown: string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const token of markdown.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    counts.set(token, (counts.get(token) ?? 0) + 1)
  }
  return counts
}

function sizeOf(tokens: ReadonlyMap<string, number>): number {
  let size = 0
  for (const count of tokens.values()) size += count
  return size
}

export function sectionSimilarity(a: string, b: string): number {
  const left = tokensOf(a)
  const right = tokensOf(b)
  const total = sizeOf(left) + sizeOf(right)
  if (total === 0) return 1
  let shared = 0
  for (const [token, count] of left) shared += Math.min(count, right.get(token) ?? 0)
  return (2 * shared) / total
}

function distance(pair: Pair): number {
  return Math.abs(pair.next - pair.prior)
}

function nearer(a: Pair, b: Pair): number {
  return distance(a) - distance(b) || a.next - b.next || a.prior - b.prior
}

function newId(seed: string, attempt: string): string {
  const text = `${seed}:${attempt}`
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return `sec_${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`
}

export function firstSectionIds(
  seed: string,
  sections: readonly { readonly heading: string | null }[],
): string[] {
  const seen = new Map<string, number>()
  return sections.map((section) => {
    const heading = normalHeading(section.heading)
    const key = heading === null ? 'intro' : `heading:${heading}`
    const count = seen.get(key) ?? 0
    seen.set(key, count + 1)
    return newId(seed, `${key}:${count}`)
  })
}

function pinProblems(
  pins: readonly SectionPin[],
  prior: readonly PriorSection[],
  size: number,
): SectionMatchProblem[] {
  const known = new Set(prior.map((section) => section.id))
  const indexes = new Set<number>()
  const ids = new Set<string>()
  const problems: SectionMatchProblem[] = []
  for (const { index, id } of pins) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= size) {
      problems.push({ kind: 'pin_out_of_range', index, id })
    } else if (!known.has(id)) {
      problems.push({ kind: 'pin_unknown_id', index, id })
    } else if (indexes.has(index) || ids.has(id)) {
      problems.push({ kind: 'pin_repeated', index, id })
    } else {
      indexes.add(index)
      ids.add(id)
    }
  }
  return problems
}

export function matchSections(
  prior: readonly PriorSection[],
  next: readonly NextSection[],
  options: MatchSectionsOptions,
): SectionMatchResult {
  const pins = options.pins ?? []
  const problems = pinProblems(pins, prior, next.length)
  if (problems.length > 0) return { ok: false, problems }

  const indexOfId = new Map(prior.map((section, index) => [section.id, index]))
  const owner: (number | undefined)[] = Array.from({ length: next.length })
  const taken = new Set<number>()
  const take = (index: number, priorIndex: number) => {
    owner[index] = priorIndex
    taken.add(priorIndex)
  }
  for (const pin of pins) take(pin.index, indexOfId.get(pin.id) ?? -1)

  next.forEach((section, index) => {
    if (owner[index] !== undefined) return
    let best: Pair | undefined
    prior.forEach((candidate, priorIndex) => {
      if (taken.has(priorIndex) || candidate.hash !== section.hash) return
      const pair = { next: index, prior: priorIndex, score: 1 }
      if (best === undefined || nearer(pair, best) < 0) best = pair
    })
    if (best !== undefined) take(index, best.prior)
  })

  const headingCount = <T extends { readonly heading: string | null }>(
    sections: readonly T[],
    open: (index: number) => boolean,
  ) => {
    const counts = new Map<string, number[]>()
    sections.forEach((section, index) => {
      const heading = normalHeading(section.heading)
      if (heading === null || !open(index)) return
      counts.set(heading, [...(counts.get(heading) ?? []), index])
    })
    return counts
  }
  const nextHeadings = headingCount(next, (index) => owner[index] === undefined)
  const priorHeadings = headingCount(prior, (index) => !taken.has(index))
  for (const [heading, indexes] of nextHeadings) {
    const priors = priorHeadings.get(heading)
    if (indexes.length === 1 && priors?.length === 1) take(indexes[0] ?? 0, priors[0] ?? 0)
  }

  const pairs: Pair[] = []
  next.forEach((section, index) => {
    prior.forEach((candidate, priorIndex) => {
      const score = sectionSimilarity(candidate.markdown, section.markdown)
      if (score >= SECTION_SIMILARITY) pairs.push({ next: index, prior: priorIndex, score })
    })
  })
  pairs.sort((a, b) => b.score - a.score || nearer(a, b))

  const ambiguous: SectionAmbiguity[] = []
  for (const pair of pairs) {
    if (owner[pair.next] !== undefined || taken.has(pair.prior)) continue
    const rivals = pairs.filter(
      (other) =>
        other !== pair &&
        (other.next === pair.next || other.prior === pair.prior) &&
        owner[other.next] === undefined &&
        !taken.has(other.prior) &&
        other.score > pair.score - SECTION_AMBIGUITY,
    )
    const chosen = [pair, ...rivals].sort(nearer)[0] ?? pair
    take(chosen.next, chosen.prior)
    if (rivals.length === 0) continue
    const others = [pair, ...rivals].filter((other) => other !== chosen)
    ambiguous.push({
      index: chosen.next,
      id: prior[chosen.prior]?.id ?? '',
      rivalIds: others
        .filter((other) => other.prior !== chosen.prior)
        .map((other) => prior[other.prior]?.id ?? ''),
      rivalIndexes: others.filter((other) => other.next !== chosen.next).map((other) => other.next),
    })
  }
  if (options.strict === true && ambiguous.length > 0) {
    return {
      ok: false,
      problems: ambiguous.map((ambiguity) => ({ kind: 'ambiguous', ...ambiguity })),
    }
  }

  const used = new Set(prior.map((section) => section.id))
  const created: string[] = []
  const ids = owner.map((priorIndex, index) => {
    if (priorIndex !== undefined) return prior[priorIndex]?.id ?? ''
    let id = newId(options.seed, String(index))
    for (let attempt = 1; used.has(id); attempt++) {
      id = newId(options.seed, `${index}:${attempt}`)
    }
    used.add(id)
    created.push(id)
    return id
  })
  return {
    ok: true,
    ids,
    kept: ids.filter((id) => indexOfId.has(id)),
    created,
    deleted: prior.filter((_, index) => !taken.has(index)).map((section) => section.id),
    ambiguous,
  }
}
