import { describe, expect, it } from 'vite-plus/test'
import { checkAgentsSize, MAX_AGENTS_CHARACTERS } from '../guards/agents-size.ts'
import { describeViolations } from '../guards/types.ts'
import { file } from '../support/fixtures.ts'
import { isAgentsFile, readRepoFiles } from '../support/repo.ts'

describe('AGENTS.md size', () => {
  it('every AGENTS.md fits in 12,000 characters', () => {
    const docs = readRepoFiles(isAgentsFile)
    expect(MAX_AGENTS_CHARACTERS).toBe(12_000)
    expect(docs.map((doc) => doc.path)).toEqual(
      expect.arrayContaining(['AGENTS.md', 'tests/AGENTS.md', '.github/AGENTS.md']),
    )
    expect(docs.length).toBeGreaterThanOrEqual(9)
    expect(describeViolations(checkAgentsSize({ docs, max: MAX_AGENTS_CHARACTERS }))).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    it('counts UTF-8 bytes and separators on the ancestor chain only', () => {
      const docs = [
        file('AGENTS.md', '€'.repeat(10_000)),
        file('a/AGENTS.md', 'a'.repeat(2766)),
        file('ab/AGENTS.md', 'b'),
        file('a/b/AGENTS.md', 'x'),
      ]
      expect(checkAgentsSize({ docs, max: 12_000 })).toEqual([
        {
          rule: 'agents-size/chain',
          file: 'a/b/AGENTS.md',
          message:
            'the instruction chain uses 32771 bytes, over 32 KiB: move version-specific detail to its own boundary',
        },
      ])
    })

    it('accepts a file exactly at the limit', () => {
      expect(
        checkAgentsSize({ docs: [file('AGENTS.md', 'x'.repeat(12_000))], max: 12_000 }),
      ).toEqual([])
    })

    it('reports a file one character over the limit', () => {
      expect(
        checkAgentsSize({
          docs: [file('packages/core/AGENTS.md', 'x'.repeat(12_001))],
          max: 12_000,
        }),
      ).toEqual([
        {
          rule: 'agents-size/too-long',
          file: 'packages/core/AGENTS.md',
          message:
            'the file has 12001 characters, 1 over the limit of 12000: move detail into a test, a lint rule or a nested AGENTS.md',
        },
      ])
    })

    it('counts characters, not UTF-16 units or bytes', () => {
      expect(
        checkAgentsSize({ docs: [file('AGENTS.md', '\u{1F600}'.repeat(6_000))], max: 12_000 }),
      ).toEqual([])
      expect(
        checkAgentsSize({ docs: [file('AGENTS.md', '\u{1F600}'.repeat(12_001))], max: 12_000 }),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ rule: 'agents-size/too-long' }),
          expect.objectContaining({ rule: 'agents-size/chain' }),
        ]),
      )
    })
  })
})
