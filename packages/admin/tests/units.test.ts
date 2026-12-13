import { describe, expect, it } from 'vite-plus/test'

import { ApiError } from '../app/lib/api.ts'
import {
  changeOf,
  headingOffsets,
  sectionDiff,
  sendChange,
  type Change,
  type Units,
} from '../app/lib/units.ts'

const HEAD =
  '---\ntitle: Edge caching guide\ndescription: How to cache at the edge.\ndate: 2026-10-01\ntags:\n  - cloudflare\n  - cms\ntranslationGroup: edge-caching-guide\n---\n'

const INTRO = '\nIntro words.\n\n'
const ALPHA = '## Alpha\n\nAlpha text about caching at the edge.\n\n'
const BETA = '## Beta\n\nBeta text about agents writing drafts.\n'
const SAVED = `${HEAD}${INTRO}${ALPHA}${BETA}`

const UNITS: Units = {
  sections: [
    {
      id: 'sec_intro',
      heading: null,
      level: 0,
      hash: '93b8ee5de49513ab613d77bf9548553e45f0e154001473341fb3ce0ea14c09d9',
    },
    {
      id: 'sec_alpha',
      heading: 'Alpha',
      level: 2,
      hash: '171260d6ce591bec79e0663e6f5f4dfc3edae973a35053f166cce1128e93d7b1',
    },
    {
      id: 'sec_beta',
      heading: 'Beta',
      level: 2,
      hash: '7b24b9bb25dd2b5c1586eaa9818cec0caf2b3d8d5884d3d0008209bb7f0db05a',
    },
  ],
  fieldHashes: {
    title: 'eb5a62480ad4e34d2d86d299b952727490a345cdac22028ccec8565b5bd9c115',
    description: '4934ba486c469c18b94834baed35f9bbc13de0d1bdff6fd45d62dcc8b9f6b3fe',
  },
}

describe('the change a save of an entry makes', () => {
  it('names the fields that changed, came or went, with the hash each had', async () => {
    const text = SAVED.replace('title: Edge caching guide', 'title: Caching')
      .replace('description: How to cache at the edge.\n', '')
      .replace('translationGroup', 'seoTitle: Edge\ntranslationGroup')

    expect(await changeOf(SAVED, text, UNITS)).toEqual({
      op: 'update_fields',
      fields: {
        title: { hash: UNITS.fieldHashes?.['title'], value: 'Caching' },
        description: { hash: UNITS.fieldHashes?.['description'], value: undefined },
        seoTitle: { hash: null, value: 'Edge' },
      },
    })
  })

  it('names the one section that changed, with its new Markdown', async () => {
    const text = SAVED.replace('Alpha text', 'Alpha words')

    expect(await changeOf(SAVED, text, UNITS)).toEqual({
      op: 'update_section',
      section: 'sec_alpha',
      hash: UNITS.sections?.[1]?.hash,
      markdown: '## Alpha\n\nAlpha words about caching at the edge.\n\n',
    })
    expect(
      await changeOf(SAVED, SAVED.replace('edge.\n\n## Beta', 'edge.\n\n\n## Beta'), UNITS),
    ).toEqual({
      op: 'update_section',
      section: 'sec_alpha',
      hash: UNITS.sections?.[1]?.hash,
      markdown: `${ALPHA}\n`,
    })
  })

  it('names a section added after another, one taken out and one moved', async () => {
    const added = `${HEAD}${INTRO}${ALPHA}## Gamma\n\nNew.\n\n${BETA}`
    const taken = `${HEAD}${INTRO}${BETA}`
    const moved = `${HEAD}${INTRO}${BETA}\n${ALPHA}`

    expect(await changeOf(SAVED, added, UNITS)).toEqual({
      op: 'insert_section',
      after: 'sec_alpha',
      markdown: '## Gamma\n\nNew.\n\n',
    })
    expect(await changeOf(SAVED, taken, UNITS)).toEqual({
      op: 'delete_section',
      section: 'sec_alpha',
      hash: UNITS.sections?.[1]?.hash,
    })
    expect(await changeOf(SAVED, moved, UNITS)).toEqual({
      op: 'move_section',
      section: 'sec_alpha',
      hash: UNITS.sections?.[1]?.hash,
      after: 'sec_beta',
    })
  })

  it('puts a section first in a file with no frontmatter and no text above its first heading', async () => {
    const units: Units = { sections: (UNITS.sections ?? []).slice(1), fieldHashes: {} }

    expect(await changeOf(`${ALPHA}${BETA}`, `${BETA}\n${ALPHA}`, units)).toEqual({
      op: 'move_section',
      section: 'sec_alpha',
      hash: UNITS.sections?.[1]?.hash,
      after: 'sec_beta',
    })
    expect(await changeOf(`${ALPHA}${BETA}`, `## Zero\n\n${ALPHA}${BETA}`, units)).toEqual({
      op: 'insert_section',
      after: null,
      markdown: '## Zero\n\n',
    })
  })

  it('splits at the headings of sections only, never inside a code block', async () => {
    const inner = '```\n## Not a section\n```\n'
    const fenced = `${HEAD}${INTRO}${ALPHA}## Beta\n\n### Deeper\n\n~~~md\n${inner}~~~\n`
    const units: Units = {
      ...UNITS,
      sections: [
        ...(UNITS.sections ?? []).slice(0, 2),
        {
          id: 'sec_beta',
          heading: 'Beta',
          level: 2,
          hash: '0f28bba64cdd8328ec3eac35fd3ed417409939eb485e736fe70ba005642a0d19',
        },
      ],
    }

    expect(await changeOf(fenced, fenced.replace('Not a', 'No'), units)).toMatchObject({
      op: 'update_section',
      section: 'sec_beta',
    })
  })

  it('saves the whole file when it cannot name one part', async () => {
    const both = SAVED.replace('Caching guide', 'x')
      .replace('title: Edge', 'title: New')
      .replace('Beta text', 'Beta words')
    const two = SAVED.replace('Alpha text', 'A').replace('Beta text', 'B')
    const swapped = `${HEAD}\nOther words.\n\n${BETA}\n${ALPHA}`

    for (const [saved, text, units] of [
      [SAVED, both, UNITS],
      [SAVED, two, UNITS],
      [SAVED, swapped, UNITS],
      [SAVED, SAVED.replace('Alpha text', 'A'), { fieldHashes: UNITS.fieldHashes }],
      [SAVED, SAVED.replace('title: Edge', 'title: New'), { sections: UNITS.sections }],
      [
        `${ALPHA}${BETA}`,
        `${BETA}## Gamma\n\nNew.\n`,
        { ...UNITS, sections: (UNITS.sections ?? []).slice(1) },
      ],
      [SAVED.replace('Beta text', 'Older'), SAVED, UNITS],
      [SAVED, SAVED.replace('tags:', 'tags: ['), UNITS],
    ] as const) {
      expect(await changeOf(saved, text, units)).toEqual({ op: 'update_draft' })
    }
  })
})

describe('sending the change of a save', () => {
  const WHOLE: Change = { op: 'update_draft' }
  const part: Change = { op: 'delete_section', section: 'sec_alpha', hash: 'h' }

  function refusing(code: string) {
    const sent: Change[] = []
    const send = async (change: Change) => {
      sent.push(change)
      if (change.op !== 'update_draft') throw new ApiError(code, 'No.', 'Fix.')
      return 'saved'
    }
    return { sent, send }
  }

  it('sends the whole file when the server cannot take the part', async () => {
    const { sent, send } = refusing('invalid_input')

    expect(await sendChange(part, send)).toBe('saved')
    expect(sent).toEqual([part, { op: 'update_draft' }])
  })

  it('passes on any other refusal, and a refused whole file', async () => {
    const sent: Change[] = []
    const failing = (error: Error) => async (change: Change) => {
      sent.push(change)
      throw error
    }
    const unlike = Object.assign(new Error('Unlike.'), { code: 'invalid_input' })

    await expect(
      sendChange(part, failing(new ApiError('conflict', 'No.', 'Fix.'))),
    ).rejects.toThrow('No.')
    await expect(
      sendChange(WHOLE, failing(new ApiError('invalid_input', 'Bad.', 'Fix.'))),
    ).rejects.toThrow('Bad.')
    await expect(sendChange(part, failing(unlike))).rejects.toThrow('Unlike.')
    expect(sent).toEqual([part, WHOLE, part])
  })
})

describe('where the sections of an entry start', () => {
  it('names the offset of each heading that starts a section, past the frontmatter and outside code', () => {
    const markdown =
      '---\ntitle: A\n# a comment\n---\nIntro.\n## One\n### Deep\n```\n## Code\n```\n# Two\n'

    expect(headingOffsets(markdown, 2)).toEqual([36, 68])
    expect(markdown.slice(36, 42)).toBe('## One')
    expect(markdown.slice(68, 73)).toBe('# Two')
    expect(headingOffsets(markdown, 3)).toEqual([36, 43, 68])
  })
})

describe('the sections two revisions differ in', () => {
  it('pairs sections by heading, and names those changed, only in the later one, or only in the earlier', () => {
    const before = `${HEAD}${INTRO}${ALPHA}${BETA}`
    const after = `${HEAD}\nIntro, rewritten.\n\n${BETA}\n## Gamma ##\n\nNew.\n`

    expect(sectionDiff(before, after, 2)).toEqual([
      { heading: null, change: 'changed' },
      { heading: 'Gamma', change: 'added' },
      { heading: 'Alpha', change: 'removed' },
    ])
    expect(sectionDiff(before, `${HEAD}${INTRO}${BETA}\n${ALPHA}`, 2)).toEqual([])
  })
})
