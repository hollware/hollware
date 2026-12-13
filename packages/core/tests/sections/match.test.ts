import { describe, expect, it } from 'vite-plus/test'

import { firstSectionIds, matchSections, sectionSimilarity } from '../../src/sections/match.ts'
import { sectionHash } from '../../src/sections/split.ts'

interface Draft {
  readonly heading: string | null
  readonly body: string
}

function markdownOf({ heading, body }: Draft): string {
  return heading === null ? `${body}\n\n` : `## ${heading}\n\n${body}\n\n`
}

async function sections(drafts: readonly Draft[]) {
  return Promise.all(
    drafts.map(async (draft) => {
      const markdown = markdownOf(draft)
      return { heading: draft.heading, markdown, hash: await sectionHash({ markdown }) }
    }),
  )
}

async function withIds(drafts: readonly Draft[], ids: readonly string[]) {
  return (await sections(drafts)).map((section, index) => ({ ...section, id: ids[index] ?? '' }))
}

const INTRO: Draft = { heading: null, body: 'Hollware keeps the content of a site in D1.' }
const ALPHA: Draft = {
  heading: 'Alpha',
  body: 'Agents write Markdown over MCP and every write is checked against the contracts of the collection before it is stored as a draft.',
}
const BETA: Draft = {
  heading: 'Beta',
  body: 'A person reviews the draft in the admin and approves it, and then the entry is published to every site that reads it.',
}
const GAMMA: Draft = {
  heading: 'Gamma',
  body: 'Sites read published content over Workers RPC, and a cache tag lets them drop what changed.',
}
const PRIOR_IDS = ['sec_intro', 'sec_alpha', 'sec_beta', 'sec_gamma']

async function match(next: readonly Draft[], options: { strict?: boolean } = {}) {
  return matchSections(
    await withIds([INTRO, ALPHA, BETA, GAMMA], PRIOR_IDS),
    await sections(next),
    {
      seed: 'entry-1',
      ...options,
    },
  )
}

describe('matchSections', () => {
  it('keeps the id of a section that moved', async () => {
    expect(await match([INTRO, GAMMA, ALPHA, BETA])).toStrictEqual({
      ok: true,
      ids: ['sec_intro', 'sec_gamma', 'sec_alpha', 'sec_beta'],
      kept: ['sec_intro', 'sec_gamma', 'sec_alpha', 'sec_beta'],
      created: [],
      deleted: [],
      ambiguous: [],
    })
  })

  it('keeps the id of a section whose text changed under the same heading', async () => {
    const result = await match([
      INTRO,
      { heading: ' alpha ', body: 'Something else entirely.' },
      BETA,
      GAMMA,
    ])
    expect(result).toMatchObject({ ok: true, ids: PRIOR_IDS, created: [], deleted: [] })
  })

  it('keeps the id of a renamed section whose text is the same', async () => {
    const result = await match([INTRO, ALPHA, { heading: 'Review', body: BETA.body }, GAMMA])
    expect(result).toMatchObject({ ok: true, ids: PRIOR_IDS, created: [], deleted: [] })
  })

  it('keeps the id of a renamed section whose text was edited a little', async () => {
    const result = await match([
      INTRO,
      ALPHA,
      {
        heading: 'Review',
        body: 'A person reviews each draft in the admin and approves it, and only then is the entry published to every site.',
      },
      GAMMA,
    ])
    expect(result).toMatchObject({ ok: true, ids: PRIOR_IDS })
  })

  it('gives a new id to a section that is renamed and rewritten', async () => {
    const result = await match([
      INTRO,
      ALPHA,
      { heading: 'Pricing', body: 'One plan, billed by the month.' },
      GAMMA,
    ])
    expect(result).toStrictEqual({
      ok: true,
      ids: ['sec_intro', 'sec_alpha', 'sec_816993e59f6908b6', 'sec_gamma'],
      kept: ['sec_intro', 'sec_alpha', 'sec_gamma'],
      created: ['sec_816993e59f6908b6'],
      deleted: ['sec_beta'],
      ambiguous: [],
    })
  })

  it('reports a deleted section', async () => {
    expect(await match([INTRO, ALPHA, GAMMA])).toMatchObject({
      ids: ['sec_intro', 'sec_alpha', 'sec_gamma'],
      created: [],
      deleted: ['sec_beta'],
    })
  })

  it('gives the id of a split section to the piece most like it', async () => {
    const result = await match([
      INTRO,
      {
        heading: 'Writing',
        body: 'Agents write Markdown over MCP and every write is checked against the contracts of the collection.',
      },
      { heading: 'Storage', body: 'It is stored as a draft.' },
      BETA,
      GAMMA,
    ])
    expect(result).toMatchObject({
      ids: ['sec_intro', 'sec_alpha', 'sec_816993e59f6908b6', 'sec_beta', 'sec_gamma'],
      deleted: [],
    })
  })

  it('gives the id of two merged sections to the one that brings more text', async () => {
    const result = await match([
      INTRO,
      ALPHA,
      { heading: 'Publishing', body: `${BETA.body} ${GAMMA.body}` },
    ])
    expect(result).toMatchObject({
      ids: ['sec_intro', 'sec_alpha', 'sec_beta'],
      created: [],
      deleted: ['sec_gamma'],
    })
  })

  it('settles a near tie by the nearest position and reports it', async () => {
    const prior = await withIds(
      [
        { heading: 'Note', body: 'alpha beta gamma delta' },
        { heading: 'Note', body: 'alpha beta gamma epsilon' },
      ],
      ['sec_one', 'sec_two'],
    )
    const next = await sections([
      { heading: 'Other', body: 'Unrelated words here.' },
      { heading: 'Note', body: 'alpha beta gamma zeta' },
    ])
    expect(matchSections(prior, next, { seed: 's' })).toMatchObject({
      ok: true,
      ids: ['sec_7ee8307a499630bf', 'sec_two'],
      deleted: ['sec_one'],
      ambiguous: [{ index: 1, id: 'sec_two', rivalIds: ['sec_one'], rivalIndexes: [] }],
    })
    expect(matchSections(prior, next, { seed: 's', strict: true })).toStrictEqual({
      ok: false,
      problems: [
        { kind: 'ambiguous', index: 1, id: 'sec_two', rivalIds: ['sec_one'], rivalIndexes: [] },
      ],
    })
  })

  it('gives the id an agent pinned, before anything else', async () => {
    const prior = await withIds([INTRO, ALPHA, BETA, GAMMA], PRIOR_IDS)
    const next = await sections([INTRO, { heading: 'Pricing', body: 'One plan.' }, ALPHA])
    expect(
      matchSections(prior, next, { seed: 'entry-1', pins: [{ index: 1, id: 'sec_alpha' }] }),
    ).toMatchObject({ ids: ['sec_intro', 'sec_alpha', 'sec_816993e59f6908b6'] })
    expect(
      matchSections(prior, await sections([INTRO, ALPHA]), {
        seed: 'entry-1',
        pins: [{ index: 0, id: 'sec_beta' }],
      }),
    ).toMatchObject({ ids: ['sec_beta', 'sec_alpha'], deleted: ['sec_intro', 'sec_gamma'] })
  })

  it('refuses a pin to an unknown id, out of range or repeated', async () => {
    const prior = await withIds([INTRO, ALPHA], ['sec_intro', 'sec_alpha'])
    const next = await sections([INTRO, ALPHA])
    expect(
      matchSections(prior, next, {
        seed: 'entry-1',
        pins: [
          { index: 2, id: 'sec_alpha' },
          { index: -1, id: 'sec_alpha' },
          { index: 0, id: 'sec_nope' },
          { index: 1, id: 'sec_alpha' },
          { index: 1, id: 'sec_intro' },
          { index: 0, id: 'sec_alpha' },
        ],
      }),
    ).toStrictEqual({
      ok: false,
      problems: [
        { kind: 'pin_out_of_range', index: 2, id: 'sec_alpha' },
        { kind: 'pin_out_of_range', index: -1, id: 'sec_alpha' },
        { kind: 'pin_unknown_id', index: 0, id: 'sec_nope' },
        { kind: 'pin_repeated', index: 1, id: 'sec_intro' },
        { kind: 'pin_repeated', index: 0, id: 'sec_alpha' },
      ],
    })
  })

  it('makes the same new ids from the same seed, and never one that is taken', async () => {
    const next = await sections([
      { heading: 'One', body: 'First.' },
      { heading: 'Two', body: 'Second.' },
    ])
    expect(matchSections([], next, { seed: 'entry-1' })).toMatchObject({
      ids: ['sec_cf14575a3aece107', 'sec_d38278ee76ee1d4c'],
    })
    expect(matchSections([], next, { seed: 'entry-2' })).toMatchObject({
      ids: ['sec_d47fe7f45f0a86a5', 'sec_a2df5a7d6c8bc687'],
    })
    const taken = await withIds([{ heading: 'Gone', body: 'Old words.' }], ['sec_cf14575a3aece107'])
    expect(matchSections(taken, next, { seed: 'entry-1' })).toMatchObject({
      ids: ['sec_1e055c8c46eb80ad', 'sec_d38278ee76ee1d4c'],
      deleted: ['sec_cf14575a3aece107'],
    })
  })

  it('keeps an id at a similarity of 0.6 and makes a new one below it', async () => {
    const prior = await withIds([{ heading: 'P', body: 'a b c d' }], ['sec_p'])
    expect(
      matchSections(prior, await sections([{ heading: 'Q', body: 'a b c e' }]), { seed: 's' }),
    ).toMatchObject({ ids: ['sec_p'] })
    expect(
      matchSections(prior, await sections([{ heading: 'Q', body: 'a b f e' }]), { seed: 's' }),
    ).toMatchObject({ ids: ['sec_7ee8307a499630bf'], deleted: ['sec_p'] })
  })

  it('gives a repeated section the id of the copy nearest to it', async () => {
    const prior = await withIds([GAMMA, ALPHA, BETA, GAMMA], ['sec_g1', 'sec_a', 'sec_b', 'sec_g2'])
    expect(matchSections(prior, await sections([ALPHA, BETA, GAMMA]), { seed: 's' })).toMatchObject(
      {
        ids: ['sec_a', 'sec_b', 'sec_g2'],
        deleted: ['sec_g1'],
      },
    )
  })

  it('prefers the more similar section to the nearer one when they are not close', async () => {
    const prior = await withIds(
      [
        { heading: 'One', body: 'a b c d e f g' },
        { heading: 'Two', body: 'a b c d e f g h i j k' },
      ],
      ['sec_one', 'sec_two'],
    )
    const next = await sections([{ heading: 'Three', body: 'a b c d e f g h i j k' }])
    expect(matchSections(prior, next, { seed: 's' })).toMatchObject({
      ids: ['sec_two'],
      ambiguous: [],
    })
  })

  it('takes the nearer of two sections whose similarity differs by less than 0.05, not exactly 0.05', async () => {
    const words = 'w1 w2 w3 w4 w5 w6 w7 w8 w9 w10 w11 w12 w13 w14 w15 w16 w17 w18'
    const next = await sections([
      { heading: 'Other', body: 'Unrelated.' },
      { heading: 'Note', body: words },
    ])
    const close = await withIds(
      [
        { heading: 'Note', body: `${words} d1` },
        { heading: 'Note', body: `${words} e1 e2` },
      ],
      ['sec_one', 'sec_two'],
    )
    expect(matchSections(close, next, { seed: 's' })).toMatchObject({
      ids: ['sec_7ee8307a499630bf', 'sec_two'],
      ambiguous: [{ index: 1, id: 'sec_two', rivalIds: ['sec_one'], rivalIndexes: [] }],
    })
    const apart = await withIds(
      [
        { heading: 'Note', body: words.replaceAll(' ', ', ') },
        { heading: 'Note', body: `${words} e1 e2` },
      ],
      ['sec_one', 'sec_two'],
    )
    expect(matchSections(apart, next, { seed: 's' })).toMatchObject({
      ids: ['sec_7ee8307a499630bf', 'sec_one'],
      ambiguous: [],
    })
  })

  it('reports the other new section that was as close to the one it chose', async () => {
    const prior = await withIds([{ heading: 'Note', body: 'a b c d' }], ['sec_one'])
    const next = await sections([
      { heading: 'Note', body: 'a b c e' },
      { heading: 'Note', body: 'a b c f' },
    ])
    expect(matchSections(prior, next, { seed: 's' })).toMatchObject({
      ids: ['sec_one', 'sec_6b40622d373caa20'],
      ambiguous: [{ index: 0, id: 'sec_one', rivalIds: [], rivalIndexes: [1] }],
    })
  })
  it('never weighs a rival whose section already has its id', async () => {
    const prior = await withIds(
      [
        { heading: null, body: 'a b c d e f g h i j' },
        { heading: null, body: 'a b c d e f g h x y' },
      ],
      ['sec_a', 'sec_b'],
    )
    expect(
      matchSections(
        prior,
        await sections([
          { heading: null, body: 'a b c d x y q' },
          { heading: null, body: 'a b c d e f g h i j k' },
        ]),
        { seed: 's' },
      ),
    ).toMatchObject({ ids: ['sec_b', 'sec_a'], ambiguous: [] })
    expect(
      matchSections(
        prior,
        await sections([
          { heading: null, body: 'a b c d e f g h' },
          { heading: null, body: 'a b c d e f g h i j k' },
        ]),
        { seed: 's' },
      ),
    ).toMatchObject({ ids: ['sec_b', 'sec_a'], ambiguous: [] })
  })
})

describe('firstSectionIds', () => {
  it('names a section by its seed, its heading and how many sections before it share the heading', () => {
    expect(
      firstSectionIds('ent_1', [
        { heading: null },
        { heading: 'Alpha' },
        { heading: '  ALPHA ' },
        { heading: 'Beta' },
      ]),
    ).toStrictEqual([
      'sec_8d621f41016487c1',
      'sec_7139047b2cefda24',
      'sec_9899575ae71e2328',
      'sec_c6149f450f7c3b97',
    ])
  })

  it('gives a heading the same id wherever it stands, and another seed other ids', () => {
    expect(firstSectionIds('ent_1', [{ heading: 'Beta' }, { heading: 'alpha' }])).toStrictEqual([
      'sec_c6149f450f7c3b97',
      'sec_7139047b2cefda24',
    ])
    expect(firstSectionIds('ent_2', [{ heading: null }])).toStrictEqual(['sec_f1b7e81912970dc5'])
  })
})

describe('sectionSimilarity', () => {
  it('is the Dice coefficient of the words of two sections, counted with repeats', () => {
    expect(sectionSimilarity('## A b\n\nb c', 'a B b d')).toBe(0.75)
    expect(sectionSimilarity('a', 'a a a')).toBe(0.5)
    expect(sectionSimilarity('', '')).toBe(1)
    expect(sectionSimilarity('words', '')).toBe(0)
  })
})
