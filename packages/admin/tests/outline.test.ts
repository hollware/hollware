import { describe, expect, it } from 'vite-plus/test'

import { headingIndex, moveAnchor, staleHeadings } from '../app/lib/outline.ts'
import type { Unit } from '../app/lib/units.ts'

const unit = (id: string, heading: string | null, level: number): Unit => ({
  id,
  heading,
  level,
  hash: '0'.repeat(64),
})

const SECTIONS = [
  unit('sec_open', null, 0),
  unit('sec_a', 'Alpha', 2),
  unit('sec_b', 'Beta', 2),
  unit('sec_c', 'Gamma', 2),
]

describe('moving a section of the outline', () => {
  it('puts it after the one two above, or first past the opening, or after the one below', () => {
    expect(moveAnchor(SECTIONS, 3, -1)).toEqual({ after: 'sec_a' })
    expect(moveAnchor(SECTIONS, 2, -1)).toEqual({ after: null })
    expect(moveAnchor(SECTIONS.slice(1), 1, -1)).toEqual({ after: null })
    expect(moveAnchor(SECTIONS, 1, 1)).toEqual({ after: 'sec_b' })
  })

  it('moves neither the opening, nor the first section up, nor the last down', () => {
    expect(moveAnchor(SECTIONS, 0, 1)).toBeNull()
    expect(moveAnchor(SECTIONS, 1, -1)).toBeNull()
    expect(moveAnchor(SECTIONS, 3, 1)).toBeNull()
  })
})

describe('the heading of a section on the page', () => {
  it('counts the headings before it, and has none for the opening', () => {
    expect(SECTIONS.map((_, index) => headingIndex(SECTIONS, index))).toEqual([null, 0, 1, 2])
  })
})

describe('the sections a conflict names', () => {
  it('names each by its heading, the opening by its label, and one gone by its id', () => {
    expect(staleHeadings(SECTIONS, ['sec_b', 'sec_open', 'sec_gone'], 'Opening')).toEqual([
      'Beta',
      'Opening',
      'sec_gone',
    ])
  })
})
