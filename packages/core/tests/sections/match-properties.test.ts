import { describe, expect, it } from 'vite-plus/test'

import { matchSections, type NextSection, type PriorSection } from '../../src/sections/match.ts'

function random(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const WORDS = Array.from({ length: 60 }, (_, index) => `w${index.toString(36)}`)
const HEADINGS = ['Setup', 'Usage', 'Limits', 'Pricing', 'Notes', 'Examples']

function section(heading: string | null, words: readonly string[]): NextSection {
  const body = words.join(' ')
  const markdown = heading === null ? `${body}\n\n` : `## ${heading}\n\n${body}\n\n`
  return { heading, markdown, hash: markdown }
}

function wordsOf(section: NextSection): string[] {
  return section.markdown.split('\n\n').at(-2)?.split(' ') ?? []
}

function document(next: () => number): NextSection[] {
  const pick = (items: readonly string[]) => items[Math.floor(next() * items.length)] ?? ''
  return Array.from({ length: 1 + Math.floor(next() * 8) }, (_, index) =>
    section(
      index === 0 && next() < 0.5 ? null : pick(HEADINGS),
      Array.from({ length: 1 + Math.floor(next() * 12) }, () => pick(WORDS)),
    ),
  )
}

function rewrite(prior: readonly NextSection[], next: () => number): NextSection[] {
  const pick = (items: readonly string[]) => items[Math.floor(next() * items.length)] ?? ''
  const result: NextSection[] = []
  for (const original of prior) {
    const words = wordsOf(original)
    const roll = next()
    if (roll < 0.15) continue
    if (roll < 0.3) {
      result.push(section(pick(HEADINGS), words))
    } else if (roll < 0.45) {
      result.push(
        section(
          original.heading,
          words.map((word) => (next() < 0.2 ? pick(WORDS) : word)),
        ),
      )
    } else if (roll < 0.6) {
      const cut = Math.floor(next() * words.length)
      result.push(
        section(original.heading, words.slice(0, cut)),
        section(pick(HEADINGS), words.slice(cut)),
      )
    } else if (roll < 0.7 && result.length > 0) {
      const last = result.pop()
      result.push(section(last?.heading ?? null, [...(last ? wordsOf(last) : []), ...words]))
    } else {
      result.push(original)
    }
    if (next() < 0.1) result.push(section(pick(HEADINGS), [pick(WORDS), pick(WORDS)]))
  }
  return next() < 0.3 ? result.toReversed() : result
}

function withIds(sections: readonly NextSection[]): PriorSection[] {
  return sections.map((section, index) => ({ ...section, id: `sec_${index}` }))
}

const RUNS = Array.from({ length: 500 }, (_, run) => run + 1)

describe('matchSections over generated documents', () => {
  it('gives every new section one id and never the same id twice', () => {
    for (const run of RUNS) {
      const next = random(run)
      const prior = withIds(document(next))
      const sections = next() < 0.2 ? document(next) : rewrite(prior, next)
      const result = matchSections(prior, sections, { seed: `run-${run}` })
      if (!result.ok) throw new Error(`run ${run}`)
      expect(result.ids, `run ${run}`).toHaveLength(sections.length)
      expect(new Set(result.ids).size, `run ${run}`).toBe(sections.length)
      expect([...result.kept, ...result.created].toSorted(), `run ${run}`).toStrictEqual(
        result.ids.toSorted(),
      )
      expect([...result.kept, ...result.deleted].toSorted(), `run ${run}`).toStrictEqual(
        prior.map((section) => section.id).toSorted(),
      )
    }
  })

  it('keeps every id when the same document is written again', () => {
    for (const run of RUNS) {
      const prior = withIds(document(random(run)))
      const result = matchSections(prior, prior, { seed: `run-${run}` })
      expect(result, `run ${run}`).toMatchObject({
        ids: prior.map((section) => section.id),
        created: [],
        deleted: [],
      })
    }
  })

  it('keeps every id, each with its own text, when one section moves', () => {
    for (const run of RUNS) {
      const next = random(run)
      const prior = withIds(document(next))
      const from = Math.floor(next() * prior.length)
      const to = Math.floor(next() * prior.length)
      const moved = prior.toSpliced(from, 1).toSpliced(to, 0, ...prior.slice(from, from + 1))
      const result = matchSections(prior, moved, { seed: `run-${run}` })
      if (!result.ok) throw new Error(`run ${run}`)
      expect(result.created, `run ${run}`).toStrictEqual([])
      const textOf = new Map(prior.map((section) => [section.id, section.markdown]))
      expect(
        result.ids.map((id) => textOf.get(id)),
        `run ${run}`,
      ).toStrictEqual(moved.map((section) => section.markdown))
    }
  })
})
