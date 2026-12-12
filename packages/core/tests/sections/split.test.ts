import { describe, expect, it } from 'vite-plus/test'

import { CONTENT_FIXTURES } from '../../../../tests/fixtures/content.ts'
import { readMarkdown } from '../../src/markdown/process.ts'
import { joinSections, sectionHash, splitSections } from '../../src/sections/split.ts'
import { BLOG_OPTIONS, BOM, warmUpComark } from '../markdown/support.ts'

warmUpComark()

async function split(markdown: string, splitLevel?: number) {
  const read = await readMarkdown(markdown, BLOG_OPTIONS)
  if (!read.ok) throw new Error(JSON.stringify(read.violations))
  return splitSections(markdown, read.value.document, {
    lineOffset: read.value.lineOffset,
    ...(splitLevel === undefined ? {} : { split: splitLevel }),
  })
}

const FILE = [
  '---',
  'title: Hello',
  '---',
  'Before the first heading.',
  '',
  '## One',
  '',
  'Body of one.',
  '',
  '### Inside one',
  '',
  '```md',
  '## Not a heading',
  '```',
  '',
  'Two',
  '---',
  '',
  'Setext body.',
  '',
].join('\n')

describe('splitSections', () => {
  it('cuts the body at its top-level headings up to the split, keeping the frontmatter apart', async () => {
    const result = await split(FILE)
    expect(result.head).toBe('---\ntitle: Hello\n---\n')
    expect(
      result.sections.map(({ heading, level, markdown, mdStart, mdEnd, nodeStart, nodeEnd }) => ({
        heading,
        level,
        markdown,
        mdStart,
        mdEnd,
        nodeStart,
        nodeEnd,
      })),
    ).toStrictEqual([
      {
        heading: null,
        level: 0,
        markdown: 'Before the first heading.\n\n',
        mdStart: 21,
        mdEnd: 48,
        nodeStart: 0,
        nodeEnd: 1,
      },
      {
        heading: 'One',
        level: 2,
        markdown: '## One\n\nBody of one.\n\n### Inside one\n\n```md\n## Not a heading\n```\n\n',
        mdStart: 48,
        mdEnd: 114,
        nodeStart: 1,
        nodeEnd: 5,
      },
      {
        heading: 'Two',
        level: 2,
        markdown: 'Two\n---\n\nSetext body.\n',
        mdStart: 114,
        mdEnd: 136,
        nodeStart: 5,
        nodeEnd: 7,
      },
    ])
  })

  it('starts a section at a deeper heading when the split is deeper', async () => {
    const result = await split(FILE, 3)
    expect(result.sections.map((section) => section.heading)).toStrictEqual([
      null,
      'One',
      'Inside one',
      'Two',
    ])
  })

  it('names a section by the text of its heading, without its markup', async () => {
    const result = await split('## The *big* `idea` \n\nText.\n')
    expect(result.sections.map((section) => section.heading)).toStrictEqual(['The big idea'])
  })

  it('has no intro when the body opens with a heading, and keeps a byte order mark in the head', async () => {
    const result = await split(`${BOM}# Title\n\nText.\n`)
    expect(result.head).toBe(BOM)
    expect(result.sections.map((section) => [section.heading, section.mdStart])).toStrictEqual([
      ['Title', 1],
    ])
  })

  it('gives the file back, byte for byte, for every shared fixture that parses', async () => {
    let parsed = 0
    for (const fixture of CONTENT_FIXTURES) {
      const read = await readMarkdown(fixture.markdown, BLOG_OPTIONS)
      if (!read.ok) continue
      parsed++
      const result = splitSections(fixture.markdown, read.value.document, {
        lineOffset: read.value.lineOffset,
      })
      expect(joinSections(result), fixture.path).toBe(fixture.markdown)
    }
    expect(parsed).toBeGreaterThan(10)
  })
})

describe('sectionHash', () => {
  it('is the SHA-256 of the exact Markdown of the section', async () => {
    expect(await sectionHash({ markdown: '## One\n\nBody.\n' })).toBe(
      'a3b909c8dab3846419794132dfa4b51fa448174daa558aec2d56426089234028',
    )
  })
})

describe('splitSections with Windows line breaks', () => {
  it('keeps the closing line of the frontmatter in the head', async () => {
    const result = await split('---\r\na: 1\r\n---\r\nIntro.\r\n\r\n## B\r\nText.\r\n')
    expect(result.head).toBe('---\r\na: 1\r\n---\r\n')
    expect(result.sections.map((section) => section.markdown)).toStrictEqual([
      'Intro.\r\n\r\n',
      '## B\r\nText.\r\n',
    ])
  })
})
