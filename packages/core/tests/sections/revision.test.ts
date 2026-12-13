import { describe, expect, it } from 'vite-plus/test'

import { processMarkdown } from '../../src/markdown/process.ts'
import { fieldHashes, hashedSections } from '../../src/sections/revision.ts'
import { BLOG_OPTIONS, warmUpComark } from '../markdown/support.ts'

warmUpComark()

describe('hashedSections', () => {
  it('splits the body at the given level and hashes the exact Markdown of each section', async () => {
    const markdown = '---\ntitle: A\n---\nIntro.\n\n## One\n\nBody.\n\n### Deeper\n'
    const processed = await processMarkdown(markdown, BLOG_OPTIONS)
    if (!processed.ok) throw new Error(JSON.stringify(processed.violations))

    const sections = await hashedSections(markdown, processed.value, 2)

    expect(
      sections.map(({ heading, markdown: text, hash }) => ({ heading, text, hash })),
    ).toStrictEqual([
      {
        heading: null,
        text: 'Intro.\n\n',
        hash: 'a4209f80acf231e84bb6e0efafa86be4b58e8b1e62c1e82836de1772a3dfd2c6',
      },
      {
        heading: 'One',
        text: '## One\n\nBody.\n\n### Deeper\n',
        hash: 'a0f0f401ae70f689d0aacfc6e41b45487a1d7e31ff2e546621ce20d1955a0026',
      },
    ])
    expect(
      (await hashedSections(markdown, processed.value, 3)).map((section) => section.heading),
    ).toStrictEqual([null, 'One', 'Deeper'])
  })
})

describe('fieldHashes', () => {
  it('hashes the canonical JSON of each field of the frontmatter', async () => {
    expect(
      await fieldHashes({ title: 'Hello', tags: ['a', 'b'], seo: { b: 2, a: 1 } }),
    ).toStrictEqual({
      seo: '43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777',
      tags: '0473ef2dc0d324ab659d3580c1134e9d812035905c4781fdd6d529b0c6860e13',
      title: 'c25bf945aaff8fe16826d3c1ef117044d6cc1af8e0e9f0b4162308460a8207a7',
    })
  })
})
