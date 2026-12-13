import { describe, expect, it } from 'vite-plus/test'

import type { MergeRule } from '../../src/config/fields.ts'
import { mergeEntry } from '../../src/merge/merge.ts'
import type { EntryPlace, MergeResolution, MergeSide } from '../../src/merge/types.ts'

const PLACE: EntryPlace = { slug: 'guide', parent: null, position: null }

const INTRO = 'Intro.\n\n'
const SETUP = '## Setup\n\nRun it.\n\n'
const USAGE = '## Usage\n\nUse it.\n'

type Sections = readonly (readonly [string, string])[]

function side(
  head: string,
  frontmatter: Record<string, unknown>,
  sections: Sections,
  place: EntryPlace = PLACE,
): MergeSide {
  return {
    markdown: head + sections.map(([, markdown]) => markdown).join(''),
    frontmatter,
    sections: sections.map(([id, markdown]) => ({ id, markdown })),
    place,
  }
}

const BASE_SECTIONS: Sections = [
  ['intro', INTRO],
  ['setup', SETUP],
  ['usage', USAGE],
]

const BASE = side('---\ntitle: Guide\n---\n', { title: 'Guide' }, BASE_SECTIONS)

function body(sections: Sections): MergeSide {
  return side('---\ntitle: Guide\n---\n', { title: 'Guide' }, sections)
}

function merge(
  ours: MergeSide,
  theirs: MergeSide,
  fields: Record<string, MergeRule> = {},
  base: MergeSide = BASE,
) {
  return mergeEntry({
    base,
    ours,
    theirs,
    fields: Object.fromEntries(Object.entries(fields).map(([name, merge]) => [name, { merge }])),
  })
}

function fields(
  base: Record<string, unknown>,
  ours: Record<string, unknown>,
  theirs: Record<string, unknown>,
  rules: Record<string, MergeRule> = {},
) {
  const result = merge(
    side('', ours, BASE_SECTIONS),
    side('', theirs, BASE_SECTIONS),
    rules,
    side('', base, BASE_SECTIONS),
  )
  return result.ok ? { frontmatter: result.frontmatter } : { conflicts: result.conflicts }
}

function order(ours: Sections, theirs: Sections, base: Sections = BASE_SECTIONS) {
  const result = merge(body(ours), body(theirs), {}, body(base))
  return result.ok ? result.sections.map((section) => section.id) : result.conflicts
}

describe('mergeEntry: one side changed', () => {
  it('gives the file of ours byte for byte when only ours changed', () => {
    const ours = side('---\ntitle:   "Guide, revised"  \n---\n', { title: 'Guide, revised' }, [
      ['intro', INTRO],
      ['setup', '## Setup\n\nRun it twice.\n\n'],
      ['usage', USAGE],
    ])
    const result = merge(ours, BASE)
    expect(result).toStrictEqual({
      ok: true,
      markdown:
        '---\ntitle:   "Guide, revised"  \n---\nIntro.\n\n## Setup\n\nRun it twice.\n\n## Usage\n\nUse it.\n',
      frontmatter: { title: 'Guide, revised' },
      sections: [
        { id: 'intro', markdown: 'Intro.\n\n' },
        { id: 'setup', markdown: '## Setup\n\nRun it twice.\n\n' },
        { id: 'usage', markdown: '## Usage\n\nUse it.\n' },
      ],
      place: { slug: 'guide', parent: null, position: null },
    })
  })

  it('gives the file of theirs byte for byte when only theirs changed', () => {
    const theirs = side(
      "---\ntitle: 'Guide'\ndraft: false\n---\n",
      { title: 'Guide', draft: false },
      [
        ['intro', 'Intro, published.\n\n'],
        ['setup', SETUP],
        ['usage', USAGE],
      ],
    )
    const result = merge(BASE, theirs)
    expect(result.ok && result.markdown).toBe(
      "---\ntitle: 'Guide'\ndraft: false\n---\nIntro, published.\n\n## Setup\n\nRun it.\n\n## Usage\n\nUse it.\n",
    )
  })
})

describe('mergeEntry: both sides changed', () => {
  it('takes each unit from the side that changed it and keeps the head of the side whose frontmatter wins', () => {
    const ours = body([
      ['intro', INTRO],
      ['setup', '## Setup\n\nRun it as root.\n\n'],
      ['usage', USAGE],
    ])
    const theirs = side('---\ntitle: Guide 2\n---\n', { title: 'Guide 2' }, [
      ['intro', INTRO],
      ['setup', SETUP],
      ['usage', '## Usage\n\nUse it daily.\n'],
    ])
    const result = merge(ours, theirs)
    expect(result.ok && result.markdown).toBe(
      '---\ntitle: Guide 2\n---\nIntro.\n\n## Setup\n\nRun it as root.\n\n## Usage\n\nUse it daily.\n',
    )
  })

  it('keeps the head of ours when both frontmatters are the merged one, however each is written', () => {
    const ours = side('---\ntitle: "Guide 2"\n---\n', { title: 'Guide 2' }, BASE_SECTIONS)
    const theirs = side("---\ntitle: 'Guide 2'\n---\n", { title: 'Guide 2' }, BASE_SECTIONS)
    const result = merge(ours, theirs)
    expect(result.ok && result.markdown).toBe(
      '---\ntitle: "Guide 2"\n---\nIntro.\n\n## Setup\n\nRun it.\n\n## Usage\n\nUse it.\n',
    )
  })

  it('writes the head anew when the merged frontmatter is neither side’s', () => {
    const summary = `${'A long summary. '.repeat(6)}End.`
    const ours = side('---\ntitle: Guide 2\n---\n', { title: 'Guide 2' }, BASE_SECTIONS)
    const theirs = side(
      '---\ntitle: Guide\n---\n',
      { title: 'Guide', tags: ['a', 'b: c'], date: '2026-12-13', summary },
      BASE_SECTIONS,
    )
    const result = merge(ours, theirs)
    expect(result.ok && result.markdown).toBe(
      "---\ntitle: Guide 2\ntags:\n  - a\n  - 'b: c'\ndate: 2026-12-13\nsummary: A long summary. A long summary. A long summary. A long summary. A long summary. A long summary. End.\n---\nIntro.\n\n## Setup\n\nRun it.\n\n## Usage\n\nUse it.\n",
    )
  })

  it('writes no head when the merged frontmatter is empty', () => {
    const base = side('---\na: 1\nb: 1\n---\n', { a: 1, b: 1 }, [['intro', INTRO]])
    const ours = side('---\nb: 1\n---\n', { b: 1 }, [['intro', INTRO]])
    const theirs = side('---\na: 1\n---\n', { a: 1 }, [['intro', INTRO]])
    const result = merge(ours, theirs, {}, base)
    expect(result.ok && result.markdown).toBe('Intro.\n\n')
  })
})

describe('mergeEntry: fields', () => {
  it('keeps a value both sides set alike, and the change of the side that changed it', () => {
    expect(
      fields(
        { title: 'A', summary: 'S', draft: true },
        { title: 'B', summary: 'S2', draft: true },
        { title: 'B', summary: 'S', draft: false },
      ),
    ).toStrictEqual({ frontmatter: { title: 'B', summary: 'S2', draft: false } })
  })

  it('drops a field one side removed and the other kept, and orders fields as ours, then theirs', () => {
    expect(
      fields(
        { title: 'A', summary: 'S' },
        { title: 'A', summary: 'S', author: 'ana' },
        { date: '2026-12-13', title: 'A' },
      ),
    ).toStrictEqual({ frontmatter: { title: 'A', author: 'ana', date: '2026-12-13' } })
    const merged = merge(
      side('', { title: 'A', author: 'ana' }, BASE_SECTIONS),
      side('', { date: '2026-12-13', title: 'A' }, BASE_SECTIONS),
      {},
      side('', { title: 'A' }, BASE_SECTIONS),
    )
    expect(merged.ok && Object.keys(merged.frontmatter)).toStrictEqual(['title', 'author', 'date'])
  })

  it('is a conflict when both change a field by value differently, the default rule', () => {
    const conflict = { kind: 'field', field: 'tags', base: ['a'], ours: ['a', 'b'], theirs: ['c'] }
    expect(fields({ tags: ['a'] }, { tags: ['a', 'b'] }, { tags: ['c'] })).toStrictEqual({
      conflicts: [conflict],
    })
    expect(
      fields({ tags: ['a'] }, { tags: ['a', 'b'] }, { tags: ['c'] }, { tags: 'value' }),
    ).toStrictEqual({ conflicts: [conflict] })
  })

  it('tells an absent field from a null one', () => {
    expect(fields({ title: 'A' }, { title: null }, {})).toStrictEqual({
      conflicts: [{ kind: 'field', field: 'title', base: 'A', ours: null, theirs: undefined }],
    })
  })

  it('takes theirs, what the site publishes, when both change a latest field', () => {
    expect(
      fields(
        { seen: 1, title: 'A' },
        { seen: 2, title: 'B' },
        { seen: 3, title: 'A' },
        {
          seen: 'latest',
        },
      ),
    ).toStrictEqual({ frontmatter: { seen: 3, title: 'B' } })
    expect(fields({ seen: 1 }, { seen: 2 }, { seen: 1 }, { seen: 'latest' })).toStrictEqual({
      frontmatter: { seen: 2 },
    })
  })

  it('is a conflict for a conflict field both sides changed, even alike', () => {
    expect(fields({ price: 1 }, { price: 2 }, { price: 2 }, { price: 'conflict' })).toStrictEqual({
      conflicts: [{ kind: 'field', field: 'price', base: 1, ours: 2, theirs: 2 }],
    })
    expect(fields({ price: 1 }, { price: 1 }, { price: 3 }, { price: 'conflict' })).toStrictEqual({
      frontmatter: { price: 3 },
    })
    expect(fields({ price: 1 }, { price: 2 }, { price: 1 }, { price: 'conflict' })).toStrictEqual({
      frontmatter: { price: 2 },
    })
  })

  it('unites the arrays of a union field: theirs first, then what ours added, without what either removed', () => {
    expect(
      fields(
        { tags: ['a', 'b', 'e'] },
        { tags: ['a', 'b', 'c', 'c'] },
        { tags: ['b', 'd', 'e'] },
        { tags: 'union' },
      ),
    ).toStrictEqual({ frontmatter: { tags: ['b', 'd', 'c'] } })
    expect(
      fields(
        {},
        { tags: [{ id: 1, at: 2 }] },
        { tags: [{ at: 2, id: 1 }, 'x'] },
        { tags: 'union' },
      ),
    ).toStrictEqual({ frontmatter: { tags: [{ at: 2, id: 1 }, 'x'] } })
  })

  it('is a conflict for a union field one side removed or made other than an array', () => {
    expect(fields({ tags: ['a'] }, {}, { tags: ['a', 'b'] }, { tags: 'union' })).toStrictEqual({
      conflicts: [
        { kind: 'field', field: 'tags', base: ['a'], ours: undefined, theirs: ['a', 'b'] },
      ],
    })
    expect(
      fields({ tags: ['a'] }, { tags: ['a', 'b'] }, { tags: 'c' }, { tags: 'union' }),
    ).toStrictEqual({
      conflicts: [{ kind: 'field', field: 'tags', base: ['a'], ours: ['a', 'b'], theirs: 'c' }],
    })
  })
})

describe('mergeEntry: sections', () => {
  it('is a conflict when one side edits a section the other deleted', () => {
    const edited = '## Setup\n\nRun it as root.\n\n'
    expect(
      order(
        [
          ['intro', INTRO],
          ['setup', edited],
          ['usage', USAGE],
        ],
        [
          ['intro', INTRO],
          ['usage', USAGE],
        ],
      ),
    ).toStrictEqual([{ kind: 'section', id: 'setup', base: SETUP, ours: edited, theirs: null }])
    expect(
      order(
        [
          ['intro', INTRO],
          ['usage', USAGE],
        ],
        [
          ['intro', INTRO],
          ['setup', edited],
          ['usage', USAGE],
        ],
      ),
    ).toStrictEqual([{ kind: 'section', id: 'setup', base: SETUP, ours: null, theirs: edited }])
  })

  it('is a conflict when both edit a section differently, and keeps an edit both made alike', () => {
    const result = merge(
      body([
        ['intro', 'Ours.\n\n'],
        ['setup', '## Setup\n\nSame.\n\n'],
        ['usage', USAGE],
      ]),
      body([
        ['intro', 'Theirs.\n\n'],
        ['setup', '## Setup\n\nSame.\n\n'],
        ['usage', USAGE],
      ]),
    )
    expect(result).toStrictEqual({
      ok: false,
      conflicts: [
        { kind: 'section', id: 'intro', base: INTRO, ours: 'Ours.\n\n', theirs: 'Theirs.\n\n' },
      ],
    })
  })

  it('names the conflicts of sections in the order of ours, then of theirs', () => {
    const result = merge(
      body([
        ['intro', INTRO],
        ['usage', '## Usage\n\nOurs.\n'],
      ]),
      body([
        ['intro', INTRO],
        ['setup', '## Setup\n\nTheirs.\n\n'],
        ['usage', '## Usage\n\nTheirs.\n'],
      ]),
    )
    expect(
      result.ok ? [] : result.conflicts.map((conflict) => 'id' in conflict && conflict.id),
    ).toStrictEqual(['usage', 'setup'])
  })

  it('drops a section one side deleted and the other kept', () => {
    expect(
      order(
        [
          ['intro', INTRO],
          ['usage', USAGE],
        ],
        [
          ['setup', SETUP],
          ['usage', USAGE],
        ],
      ),
    ).toStrictEqual(['usage'])
  })

  it('keeps a section one side inserted where that side put it', () => {
    expect(
      order(
        [
          ['intro', INTRO],
          ['setup', SETUP],
          ['faq', '## FAQ\n\n'],
          ['usage', USAGE],
        ],
        [
          ['notice', 'Notice.\n\n'],
          ['intro', INTRO],
          ['setup', SETUP],
          ['usage', USAGE],
        ],
      ),
    ).toStrictEqual(['notice', 'intro', 'setup', 'faq', 'usage'])
  })

  it('puts the sections both sides inserted at one point theirs first, then ours, each in its order', () => {
    expect(
      order(
        [
          ['intro', INTRO],
          ['setup', SETUP],
          ['ours-1', 'O1.\n\n'],
          ['ours-2', 'O2.\n\n'],
          ['usage', USAGE],
        ],
        [
          ['intro', INTRO],
          ['setup', SETUP],
          ['theirs-1', 'T1.\n\n'],
          ['theirs-2', 'T2.\n\n'],
          ['usage', USAGE],
        ],
      ),
    ).toStrictEqual(['intro', 'setup', 'theirs-1', 'theirs-2', 'ours-1', 'ours-2', 'usage'])
  })

  it('puts a section inserted after one the other side deleted after the section before it', () => {
    expect(
      order(
        [
          ['intro', INTRO],
          ['setup', SETUP],
          ['faq', '## FAQ\n\n'],
          ['usage', USAGE],
        ],
        [
          ['intro', INTRO],
          ['usage', USAGE],
        ],
      ),
    ).toStrictEqual(['intro', 'faq', 'usage'])
  })

  it('keeps once a section both inserted alike, where theirs put it, and is a conflict when they differ', () => {
    expect(
      order(
        [
          ['intro', INTRO],
          ['setup', SETUP],
          ['usage', USAGE],
          ['faq', '## FAQ\n\n'],
        ],
        [
          ['faq', '## FAQ\n\n'],
          ['intro', INTRO],
          ['setup', SETUP],
          ['usage', USAGE],
        ],
      ),
    ).toStrictEqual(['faq', 'intro', 'setup', 'usage'])
    expect(
      order(
        [
          ['intro', INTRO],
          ['faq', '## FAQ\n\nOurs.\n'],
        ],
        [
          ['intro', INTRO],
          ['faq', '## FAQ\n\nTheirs.\n'],
        ],
        [['intro', INTRO]],
      ),
    ).toStrictEqual([
      {
        kind: 'section',
        id: 'faq',
        base: null,
        ours: '## FAQ\n\nOurs.\n',
        theirs: '## FAQ\n\nTheirs.\n',
      },
    ])
  })
})

describe('mergeEntry: the order of the sections', () => {
  it('takes the order of the side that reordered, with the text of either side', () => {
    const merged = merge(
      body([
        ['intro', INTRO],
        ['usage', USAGE],
        ['setup', SETUP],
      ]),
      body([
        ['intro', INTRO],
        ['setup', SETUP],
        ['usage', '## Usage\n\nUse it daily.\n\n'],
      ]),
    )
    expect(merged.ok && merged.markdown).toBe(
      '---\ntitle: Guide\n---\nIntro.\n\n## Usage\n\nUse it daily.\n\n## Setup\n\nRun it.\n\n',
    )
    expect(
      order(BASE_SECTIONS, [
        ['setup', SETUP],
        ['intro', INTRO],
        ['usage', USAGE],
      ]),
    ).toStrictEqual(['setup', 'intro', 'usage'])
  })

  it('keeps an order both sides chose alike', () => {
    const reordered: Sections = [
      ['usage', USAGE],
      ['intro', INTRO],
      ['setup', SETUP],
    ]
    expect(order(reordered, reordered)).toStrictEqual(['usage', 'intro', 'setup'])
  })

  it('compares the orders over the sections both sides kept', () => {
    expect(
      order(
        [
          ['intro', INTRO],
          ['usage', USAGE],
        ],
        [
          ['usage', USAGE],
          ['setup', SETUP],
          ['intro', INTRO],
        ],
      ),
    ).toStrictEqual(['usage', 'intro'])
    expect(
      order(
        [
          ['usage', USAGE],
          ['setup', SETUP],
          ['intro', INTRO],
        ],
        [
          ['intro', INTRO],
          ['usage', USAGE],
        ],
      ),
    ).toStrictEqual(['usage', 'intro'])
  })

  it('is a conflict when both reorder differently, naming every side’s ids in order', () => {
    expect(
      order(
        [
          ['usage', USAGE],
          ['intro', INTRO],
          ['setup', SETUP],
          ['faq', '## FAQ\n\n'],
        ],
        [
          ['intro', INTRO],
          ['usage', USAGE],
          ['setup', SETUP],
          ['notes', '## Notes\n'],
        ],
        [...BASE_SECTIONS, ['notes', '## Notes\n']],
      ),
    ).toStrictEqual([
      {
        kind: 'order',
        base: ['intro', 'setup', 'usage', 'notes'],
        ours: ['usage', 'intro', 'setup', 'faq'],
        theirs: ['intro', 'usage', 'setup', 'notes'],
      },
    ])
  })
})

describe('mergeEntry: the place', () => {
  const moved = { slug: 'guide-2', parent: null, position: null }
  const nested = { slug: 'guide', parent: 'docs', position: 0 }

  it('takes the place of the side that moved the entry, or the one both chose', () => {
    const ours = side('---\ntitle: Guide\n---\n', { title: 'Guide' }, BASE_SECTIONS, moved)
    const theirs = side('---\ntitle: Guide\n---\n', { title: 'Guide' }, BASE_SECTIONS, nested)
    expect(merge(ours, BASE)).toMatchObject({ ok: true, place: moved })
    expect(merge(BASE, theirs)).toMatchObject({ ok: true, place: nested })
    expect(merge(ours, ours)).toMatchObject({ ok: true, place: moved })
  })

  it('is a conflict when both move it differently, after every other conflict', () => {
    const ours = side('', { title: 'B' }, BASE_SECTIONS, moved)
    const theirs = side('', { title: 'C' }, BASE_SECTIONS, nested)
    expect(merge(ours, theirs)).toStrictEqual({
      ok: false,
      conflicts: [
        { kind: 'field', field: 'title', base: 'Guide', ours: 'B', theirs: 'C' },
        { kind: 'place', base: PLACE, ours: moved, theirs: nested },
      ],
    })
  })
})

describe('mergeEntry: conflicts', () => {
  it('names one conflict per unit: fields, then sections, then the order', () => {
    const result = merge(
      side('', { title: 'B', summary: 'X' }, [
        ['usage', '## Usage\n\nOurs.\n'],
        ['intro', INTRO],
        ['setup', SETUP],
      ]),
      side('', { title: 'C', summary: 'Y' }, [
        ['intro', INTRO],
        ['usage', '## Usage\n\nTheirs.\n'],
        ['setup', SETUP],
      ]),
    )
    expect(result.ok ? [] : result.conflicts.map((conflict) => conflict.kind)).toStrictEqual([
      'field',
      'field',
      'section',
      'order',
    ])
  })
})

describe('mergeEntry: resolutions', () => {
  const moved = { slug: 'guide-2', parent: null, position: null }
  const nested = { slug: 'guide', parent: 'docs', position: 0 }
  const OURS_SETUP = '## Setup\n\nOurs.\n\n'
  const THEIRS_SETUP = '## Setup\n\nTheirs.\n\n'
  const ours = side(
    '---\ntitle: B\n---\n',
    { title: 'B', tags: ['a'] },
    [
      ['setup', OURS_SETUP],
      ['intro', INTRO],
      ['usage', USAGE],
    ],
    moved,
  )
  const theirs = side(
    '---\ntitle: C\n---\n',
    { title: 'C', tags: ['b'] },
    [
      ['intro', INTRO],
      ['usage', USAGE],
      ['setup', THEIRS_SETUP],
    ],
    nested,
  )
  const resolve = (resolutions: MergeResolution[]) =>
    mergeEntry({ base: BASE, ours, theirs, fields: {}, resolutions })

  it('settles each conflict by the side it takes', () => {
    const takeOurs = resolve([
      { kind: 'field', field: 'title', take: 'ours' },
      { kind: 'field', field: 'tags', take: 'theirs' },
      { kind: 'section', id: 'setup', take: 'theirs' },
      { kind: 'order', take: 'ours' },
      { kind: 'place', take: 'theirs' },
    ])
    const takeTheirs = resolve([
      { kind: 'field', field: 'title', take: 'theirs' },
      { kind: 'field', field: 'tags', take: 'ours' },
      { kind: 'section', id: 'setup', take: 'ours' },
      { kind: 'order', take: 'theirs' },
      { kind: 'place', take: 'ours' },
    ])
    expect(takeOurs).toStrictEqual({
      ok: true,
      markdown: `---\ntitle: B\ntags:\n  - b\n---\n${THEIRS_SETUP}${INTRO}${USAGE}`,
      frontmatter: { title: 'B', tags: ['b'] },
      sections: [
        { id: 'setup', markdown: THEIRS_SETUP },
        { id: 'intro', markdown: INTRO },
        { id: 'usage', markdown: USAGE },
      ],
      place: nested,
    })
    expect(takeTheirs).toMatchObject({
      ok: true,
      frontmatter: { title: 'C', tags: ['a'] },
      sections: [
        { id: 'intro', markdown: INTRO },
        { id: 'usage', markdown: USAGE },
        { id: 'setup', markdown: OURS_SETUP },
      ],
      place: moved,
    })
  })

  it('gives a unit the value or Markdown it names, deletes a section given null and leaves out a field given undefined', () => {
    const result = resolve([
      { kind: 'field', field: 'title', value: 'D' },
      { kind: 'field', field: 'tags', value: undefined },
      { kind: 'section', id: 'setup', markdown: null },
      { kind: 'section', id: 'intro', markdown: 'Another intro.\n\n' },
      { kind: 'order', take: 'theirs' },
      { kind: 'place', take: 'ours' },
    ])
    expect(result).toStrictEqual({
      ok: true,
      markdown: `---\ntitle: D\n---\nAnother intro.\n\n${USAGE}`,
      frontmatter: { title: 'D' },
      sections: [
        { id: 'intro', markdown: 'Another intro.\n\n' },
        { id: 'usage', markdown: USAGE },
      ],
      place: moved,
    })
  })

  it('names the conflicts no resolution settles', () => {
    expect(resolve([{ kind: 'field', field: 'title', take: 'ours' }])).toStrictEqual({
      ok: false,
      conflicts: [
        { kind: 'field', field: 'tags', base: undefined, ours: ['a'], theirs: ['b'] },
        { kind: 'section', id: 'setup', base: SETUP, ours: OURS_SETUP, theirs: THEIRS_SETUP },
        {
          kind: 'order',
          base: ['intro', 'setup', 'usage'],
          ours: ['setup', 'intro', 'usage'],
          theirs: ['intro', 'usage', 'setup'],
        },
        { kind: 'place', base: PLACE, ours: moved, theirs: nested },
      ],
    })
  })
})

describe('mergeEntry: its input', () => {
  it('refuses a side that repeats the id of a section', () => {
    const repeated = side('', {}, [
      ['intro', INTRO],
      ['intro', SETUP],
    ])
    expect(() => merge(BASE, BASE, {}, repeated)).toThrow(
      'A side of a merge repeats the id of a section.',
    )
  })

  it('refuses a side whose Markdown does not end with its sections', () => {
    const torn = { ...BASE, markdown: `${BASE.markdown}Tail.\n` }
    expect(() => merge(BASE, torn)).toThrow(
      'The Markdown of a side of a merge does not end with its sections.',
    )
  })
})
