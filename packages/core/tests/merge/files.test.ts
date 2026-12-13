import { describe, expect, it } from 'vite-plus/test'

import { processMarkdown } from '../../src/markdown/process.ts'
import { mergeEntry } from '../../src/merge/merge.ts'
import type { MergeSide } from '../../src/merge/types.ts'
import { firstSectionIds } from '../../src/sections/match.ts'
import { splitSections } from '../../src/sections/split.ts'
import { BLOG_OPTIONS, warmUpComark } from '../markdown/support.ts'

warmUpComark()

const PLACE = { slug: 'install', parent: null, position: null }

async function side(markdown: string): Promise<MergeSide> {
  const processed = await processMarkdown(markdown, BLOG_OPTIONS)
  if (!processed.ok) throw new Error(JSON.stringify(processed.violations))
  const { sections } = splitSections(markdown, processed.value, { split: 2 })
  const ids = firstSectionIds('entry', sections)
  return {
    markdown,
    frontmatter: processed.value.frontmatter,
    sections: sections.map((section, index) => ({
      id: ids[index] ?? '',
      markdown: section.markdown,
    })),
    place: PLACE,
  }
}

const BASE = [
  '---',
  'title: Install',
  '---',
  'Three steps.',
  '',
  '## Download',
  '',
  'Get the file.',
  '',
  '## Run',
  '',
  'Run   it,   spaced   as written.',
  '',
].join('\r\n')

describe('mergeEntry on files split by the pipeline', () => {
  it('joins the sections each side edited and leaves every other byte as written', async () => {
    const ours = BASE.replace('Get the file.', 'Get the file from the site.')
    const theirs = BASE.replace('## Run\r\n', '## Run\r\n\r\n> Needs Node.\r\n')

    const result = mergeEntry({
      base: await side(BASE),
      ours: await side(ours),
      theirs: await side(theirs),
      fields: {},
    })

    expect(result.ok && result.markdown).toBe(
      '---\r\ntitle: Install\r\n---\r\nThree steps.\r\n\r\n## Download\r\n\r\nGet the file from the site.\r\n\r\n## Run\r\n\r\n> Needs Node.\r\n\r\nRun   it,   spaced   as written.\r\n',
    )
  })
})
