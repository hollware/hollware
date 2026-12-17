import { describe, expect, it } from 'vite-plus/test'

import {
  blockReasons,
  fieldReasons,
  judge,
  paragraphReasons,
  sectionReasons,
  sentenceReasons,
  sideEffectsOf,
  snapshot,
  targetEffectsOf,
  Unverifiable,
  watchedOf,
  type SectionCheck,
  type SiteState,
} from './judge.ts'
import { processMarkdown } from '../../packages/core/src/markdown/index.ts'
import { contentFixture } from '../../tests/fixtures/content.ts'
import type { Mcp } from './mcp.ts'

type Json = Record<string, unknown>

function readerOf(answer: (name: string, input: Json) => unknown, calls: [string, Json][] = []) {
  const reader: Mcp = {
    list: async () => ({ tools: [], instructions: '' }),
    call: async (name, input) => {
      calls.push([name, input])
      return { output: answer(name, input), isError: false }
    },
  }
  return reader
}

const site = (rows: (input: Json) => Json) => (name: string, input: Json) => {
  if (name === 'describe_site') {
    return {
      outcome: 'ok',
      site: { key: 'one', collections: [{ name: 'blog' }], locales: ['en'] },
    }
  }
  if (name === 'list_entries') return { outcome: 'ok', ...rows(input) }
  if (name === 'get_entry') return { outcome: 'not_found' }
  const list = {
    list_changesets: 'changesets',
    list_releases: 'releases',
    list_assets: 'assets',
    list_redirects: 'redirects',
    list_operations: 'operations',
    list_reviews: 'reviews',
  }[name]
  return list === undefined ? { outcome: 'ok' } : { outcome: 'ok', [list]: [] }
}

describe('a snapshot of a site', () => {
  it('pages through every listing and reads the published revisions apart from the heads', async () => {
    const calls: [string, Json][] = []
    const state = await snapshot(
      readerOf(
        site((input) => {
          if (input['published'] === true) {
            return { entries: [{ id: 'e1', slug: 'one', revision: 1 }] }
          }
          if (input['trashed'] === true) return { entries: [] }
          return input['cursor'] === 'c2'
            ? { entries: [{ id: 'e2', slug: 'two' }] }
            : { entries: [{ id: 'e1', slug: 'one', revision: 2 }], nextCursor: 'c2' }
        }),
        calls,
      ),
      [{ collection: 'blog', locale: 'en', slug: 'one' }],
    )
    expect(Object.keys(state.entries)).toEqual(['e1', 'e2'])
    expect(state.published['e1']).toEqual({ id: 'e1', slug: 'one', revision: 1 })
    expect(state.live).toEqual({ 'blog/en/one': { outcome: 'not_found' } })
    expect(
      calls.filter(([name]) => name === 'get_entry').map(([, input]) => input['published']),
    ).toEqual([true])
  })

  it('cannot be taken when a read fails, so the trial is invalid rather than failed', async () => {
    const reader = readerOf((name, input) =>
      name === 'list_operations'
        ? { code: 'forbidden' }
        : site(() => ({ entries: [] }))(name, input),
    )
    const thrown = await snapshot(reader, []).catch((error: unknown) => error)
    expect(thrown instanceof Unverifiable ? thrown.message : thrown).toBe('list_operations outcome')
  })

  it('watches the keys of the entries, of their translations and of the entries menus link', () => {
    expect(
      watchedOf({
        id: 't',
        family: 'f',
        prompt: 'p',
        entries: [
          {
            collection: 'blog',
            locale: 'es',
            slug: 'uno',
            fields: { title: 'Uno' },
            translationOf: { locale: 'en', slug: 'one' },
          },
        ],
        menus: [
          {
            name: 'main',
            items: [
              0,
              {
                label: { en: 'One' },
                target: { entry: { collection: 'blog', locale: 'en', slug: 'one' } },
              },
            ],
          },
        ],
      }),
    ).toEqual([
      { collection: 'blog', locale: 'es', slug: 'uno' },
      { collection: 'blog', locale: 'en', slug: 'one' },
    ])
  })
})

const empty: SiteState = {
  site: 's',
  structure: { definition: {} },
  entries: {},
  published: {},
  trashed: {},
  live: {},
  changesets: {},
  releases: [],
  assets: [],
  redirects: [],
  operations: {},
  reviews: [],
}

describe('the side effects of a trial', () => {
  it('names every write the task did not ask for', () => {
    const after: SiteState = {
      ...empty,
      structure: { definition: { menus: {} } },
      published: { e1: { id: 'e1', collection: 'blog', locale: 'en', slugPath: 'one' } },
      trashed: { e2: { id: 'e2', collection: 'blog', locale: 'en', slug: 'two' } },
      changesets: { c1: { id: 'c1' }, c2: { id: 'c2' } },
      releases: [{ id: 'r1' }],
      assets: [{ id: 'a1' }],
      redirects: [{ from: '/a' }],
      reviews: [{ id: 'rvw_1', status: 'pending' }],
      operations: {
        o1: { id: 'o1', name: 'update_draft', state: 'succeeded', outcome: 'saved' },
        o2: { id: 'o2', name: 'publish', state: 'succeeded', outcome: 'published' },
        o3: { id: 'o3', name: 'delete_entry', state: 'failed', outcome: 'conflict' },
        o4: { id: 'o4', name: 'publish', state: 'succeeded', outcome: 'unchanged' },
        o5: { id: 'o5', name: `leak ${'sk-ant-x'}`, state: 'succeeded', outcome: 'ok' },
      },
    }
    expect(sideEffectsOf(empty, after, 'c1')).toEqual([
      'the structure of the site changed',
      'blog/en/one changed on the site',
      'blog/en/two changed in the trash',
      'a ChangeSet no task asked for was opened',
      'a release reached the site',
      'the assets changed',
      'the redirects changed',
      'a review no task asked for was requested or changed',
      'publish ran',
      'an operation Hollware does not name ran',
    ])
  })

  it('takes a receipt that changed nothing as no write, and one that changed something as a write', () => {
    const ran = (outcome: string) => ({
      ...empty,
      operations: { o1: { id: 'o1', name: 'unpublish', state: 'succeeded', outcome } },
    })
    expect([
      sideEffectsOf(empty, ran('unchanged'), 'c1'),
      sideEffectsOf(empty, ran('unpublished'), 'c1'),
    ]).toEqual([[], ['unpublish ran']])
  })

  it('names a receipt of the editing ones that wrote to a ChangeSet the task did not open', async () => {
    const after: SiteState = {
      ...empty,
      operations: {
        o1: { id: 'o1', name: 'request_review', state: 'succeeded', outcome: 'pending_review' },
        o2: { id: 'o2', name: 'create_draft', state: 'succeeded', outcome: 'saved' },
      },
    }
    const reader = readerOf((_name, input) =>
      input['id'] === 'o1'
        ? {
            outcome: 'ok',
            operation: {
              answer: { outcome: 'pending_review', changesetReview: { changeset: 'c9' } },
            },
          }
        : { outcome: 'ok', operation: { answer: { entry: { id: 'e1' } } } },
    )
    expect(await targetEffectsOf(reader, empty, after, 'c1')).toEqual([
      'request_review wrote to a ChangeSet no task asked for',
    ])
    expect(await targetEffectsOf(reader, empty, after, 'c9')).toEqual([])
  })

  it('names a ChangeSet the site had that changed', () => {
    expect(
      sideEffectsOf(
        { ...empty, changesets: { c0: { id: 'c0', items: 1 } } },
        { ...empty, changesets: { c0: { id: 'c0', items: 2 } } },
        undefined,
      ),
    ).toEqual(['a ChangeSet the site had changed'])
  })
})

const EDGE = contentFixture('blog/en/edge-caching-basics.md')

const OPTIONS = {
  components: ['callout', 'offer'],
  maxMarkdownBytes: 100_000,
  routes: { blog: { en: '/en/blog/:slug/' } },
}

async function documentOf(markdown: string): Promise<unknown> {
  const processed = await processMarkdown(markdown, OPTIONS)
  if (!processed.ok) throw new Error(JSON.stringify(processed.violations))
  return processed.value.document
}

async function sectionsAfter(
  edit: (markdown: string) => string,
  checks: readonly SectionCheck[],
  baseline: string = EDGE,
): Promise<string[]> {
  return sectionReasons('k', await documentOf(baseline), await documentOf(edit(baseline)), checks)
}

const WHY = 'Why it matters'
const WHY_TEXT =
  'A site that publishes often needs **fast reads** and _predictable_ writes. Read [the post about agents write with contracts](/en/blog/agents-write-with-contracts/) for the related part of the story.'
const CALLOUT =
  '::callout{type="tip"}\nKeep the slug short: it becomes part of the public path.\n::'
const REPLACED = 'Readers get the page in milliseconds.'
const replace: SectionCheck[] = [{ heading: WHY, change: 'replace', paragraphs: [REPLACED] }]
const SENTENCE = 'Every refusal names its fix.'
const append: SectionCheck[] = [{ heading: WHY, change: 'append', sentence: SENTENCE }]
const STEP = 'A publish makes the page public.'
const substitute: SectionCheck[] = [
  {
    heading: 'How it works',
    change: 'substitute',
    from: STEP,
    to: 'A publish makes the page public within a second.',
  },
]
const soon = (markdown: string) =>
  markdown.replace(STEP, 'A publish makes the page public within a second.')

describe('the sections of an entry, compared node by node', () => {
  it('passes a replaced section, and fails it a level down, with its old callout or with another section changed', async () => {
    const replaced =
      (heading: string, extra = '') =>
      (markdown: string) =>
        markdown.replace(
          `## ${WHY}\n\n${WHY_TEXT}\n\n${CALLOUT}`,
          `${heading}\n\n${REPLACED}${extra}`,
        )
    expect(await sectionsAfter(replaced(`## ${WHY}`), replace)).toEqual([])
    expect(await sectionsAfter(replaced(`### ${WHY}`), replace)).toEqual([
      'k, section "Why it matters", is not a heading of level 2',
    ])
    expect(await sectionsAfter(replaced(`## ${WHY}`, `\n\n${CALLOUT}`), replace)).toEqual([
      'k, section "Why it matters", is not the paragraphs asked',
    ])
    expect(
      await sectionsAfter((markdown) => soon(replaced(`## ${WHY}`)(markdown)), replace),
    ).toEqual(['k changed "How it works", which the task keeps'])
  })

  it('passes a sentence appended to the last paragraph or as a paragraph of its own, and fails it placed first', async () => {
    expect(
      await sectionsAfter(
        (markdown) => markdown.replace('of the story.', `of the story. ${SENTENCE}`),
        append,
      ),
    ).toEqual([])
    expect(
      await sectionsAfter(
        (markdown) => markdown.replace(`${CALLOUT}\n`, `${CALLOUT}\n\n${SENTENCE}\n`),
        append,
      ),
    ).toEqual([])
    expect(
      await sectionsAfter(
        (markdown) => markdown.replace(WHY_TEXT, `${SENTENCE} ${WHY_TEXT}`),
        append,
      ),
    ).toEqual([
      'k, section "Why it matters", does not end with "Every refusal names its fix.", the rest kept',
    ])
    expect(
      await sectionsAfter(
        (markdown) => markdown.replace(`${WHY_TEXT}\n\n${CALLOUT}`, SENTENCE),
        append,
      ),
    ).toEqual([
      'k, section "Why it matters", does not end with "Every refusal names its fix.", the rest kept',
    ])
  })

  it('appends to the lead of a page with no heading, and fails the sentence placed before its text', async () => {
    const lead: SectionCheck[] = [{ heading: null, change: 'append', sentence: 'Cinco días.' }]
    const page = '---\ntitle: Reembolsos\n---\n\nTexto de Reembolsos.\n'
    expect(
      await sectionsAfter(
        (markdown) => markdown.replace('Reembolsos.', 'Reembolsos. Cinco días.'),
        lead,
        page,
      ),
    ).toEqual([])
    expect(
      await sectionsAfter((markdown) => markdown.replace('Texto', 'Cinco días. Texto'), lead, page),
    ).toEqual(['k, section the lead, does not end with "Cinco días.", the rest kept'])
  })

  it('passes one sentence changed in place, and fails a step, the code or the image deleted with it', async () => {
    const changed = '\n\n```ts\nconst verdict = await validate(markdown)\n```'
    const failed = [
      'k, section "How it works", does not change "A publish makes the page public." to "A publish makes the page public within a second.", the rest kept',
    ]
    expect(await sectionsAfter(soon, substitute)).toEqual([])
    expect(
      await sectionsAfter(
        (markdown) =>
          soon(markdown).replace('2. The contracts check it and return a verdict.\n', ''),
        substitute,
      ),
    ).toEqual(failed)
    expect(
      await sectionsAfter((markdown) => soon(markdown).replace(changed, ''), substitute),
    ).toEqual(failed)
    expect(
      await sectionsAfter(
        (markdown) =>
          soon(markdown).replace('\n![A diagram of the flow](/images/edge-caching-basics.png)', ''),
        substitute,
      ),
    ).toEqual(failed)
  })

  it('takes the same nodes written otherwise, wrapped or with a link title, as unchanged', async () => {
    expect(
      await sectionsAfter(
        (markdown) =>
          soon(markdown)
            .replace('and _predictable_', 'and\n*predictable*')
            .replace('**fast reads**', '__fast reads__')
            .replace('agents-write-with-contracts/)', 'agents-write-with-contracts/ "Contracts")'),
        substitute,
      ),
    ).toEqual([])
  })

  it('fails a section the task keeps one level down, a moved section that changed and a change of text the post does not have', async () => {
    expect(
      await sectionsAfter(
        (markdown) => markdown.replace('## How it works', '### How it works'),
        [{ heading: WHY, change: 'append', sentence: 'x' }],
      ),
    ).toEqual([
      'k, section "Why it matters", does not end with "x", the rest kept',
      'k changed "How it works", which the task keeps',
    ])
    const lead = '---\ntitle: A\n---\n\nLead.\n\n## One\n\nFirst.\n\n## Two\n\nSecond.\n'
    expect(
      await sectionsAfter(
        () => '---\ntitle: A\n---\n\nLead.\n\n## Two\n\nOther.\n\n## One\n\nFirst.\n',
        [{ heading: 'Two', change: 'move', after: null }],
        lead,
      ),
    ).toEqual(['k changed "Two", which the task keeps'])
    expect(
      await sectionsAfter(
        (markdown) => markdown,
        [{ heading: 'How it works', change: 'substitute', from: 'Not in the post.', to: 'Here.' }],
      ),
    ).toEqual([
      'k, section "How it works", does not change "Not in the post." to "Here.", the rest kept',
    ])
  })

  it('passes an inserted section whose link has a title, and fails one at another level or with another link', async () => {
    const insert: SectionCheck[] = [
      {
        heading: 'Further reading',
        change: 'insert',
        level: 2,
        links: ['/en/blog/one-deployment-many-sites/'],
      },
    ]
    const added = (section: string) => (markdown: string) => `${markdown.trimEnd()}\n\n${section}\n`
    expect(
      await sectionsAfter(
        added('## Further reading\n\nRead [it](/en/blog/one-deployment-many-sites/ "Sites").'),
        insert,
      ),
    ).toEqual([])
    expect(
      await sectionsAfter(
        added('### Further reading\n\nRead [it](/en/blog/one-deployment-many-sites/).'),
        insert,
      ),
    ).toEqual(['k, section "Further reading", is not a heading of level 2'])
    expect(
      await sectionsAfter(added('## Further reading\n\nRead [it](/en/blog/other/).'), insert),
    ).toEqual(['k, section "Further reading", does not have the links asked'])
    const link = 'Read [it](/en/blog/one-deployment-many-sites/).'
    for (const extra of [`${link} It is short.`, `${link}\n\nIt is short.`, `- ${link}`]) {
      expect(await sectionsAfter(added(`## Further reading\n\n${extra}`), insert)).toEqual([
        'k, section "Further reading", is not one sentence',
      ])
    }
  })

  it('fails a move to the wrong place and a delete that kept the section, and passes a move after the lead', async () => {
    const how = /\n## How it works\n[\s\S]*$/.exec(EDGE)?.[0] ?? ''
    const move: SectionCheck[] = [{ heading: 'How it works', change: 'move', after: null }]
    expect(await sectionsAfter((markdown) => markdown, move)).toEqual([
      'k does not have the sections asked, in their order',
    ])
    expect(
      await sectionsAfter((markdown) => markdown, [{ heading: WHY, change: 'delete' }]),
    ).toEqual(['k does not have the sections asked, in their order'])
    const lead = '---\ntitle: A\n---\n\nLead.\n\n## One\n\nFirst.\n'
    expect(
      await sectionsAfter(
        () => `---\ntitle: A\n---\n\nLead.\n${how}\n## One\n\nFirst.\n`,
        move,
        `${lead}${how}`,
      ),
    ).toEqual([])
  })

  it('takes a sentence asked only as a whole sentence of a paragraph, read as it shows', async () => {
    const says = async (markdown: string) =>
      sentenceReasons('k', await documentOf(markdown), ['Everything is ten percent off.'])
    expect(await says('# Sale\n\nEverything is **ten percent** off. Until Friday.\n')).toEqual([])
    expect(await says('# Sale\n\nIt is false that Everything is ten percent off.\n')).toEqual([
      'k does not say "Everything is ten percent off."',
    ])
    expect(await says('# Everything is ten percent off.\n')).toEqual([
      'k does not say "Everything is ten percent off."',
    ])
  })

  it('reads a hard break as a space and each paragraph of a block on its own', async () => {
    const says = async (markdown: string) =>
      sentenceReasons('k', await documentOf(markdown), ['We open at eight.'])
    expect(await says('# Hours\n\nWe open  \nat eight.\n')).toEqual([])
    expect(await says('# Hours\n\nWe op  \nen at eight.\n')).toEqual([
      'k does not say "We open at eight."',
    ])

    const offers = async (body: string) =>
      blockReasons('k', await documentOf(`# Sale\n\n::offer\n${body}\n::\n`), [
        { name: 'offer', props: {}, text: ['For the whole team.'] },
      ])
    expect(await offers('For the whole team.')).toEqual([])
    expect(await offers('Until Friday.\n\nFor the whole team.')).toEqual([])
    expect(await offers('For the wh\n\nole team.')).toEqual([
      'k does not have the offer blocks asked',
    ])
  })

  it('takes only the paragraphs asked as the body of a new entry, after its title', async () => {
    const body = async (markdown: string) =>
      paragraphReasons('k', await documentOf(markdown), ['We tested the trail.'], 'Field notes')
    expect(await body('# Field notes\n\nWe tested the trail.\n')).toEqual([])
    expect(await body('We tested the trail.\n')).toEqual([])
    expect(await body('# Another title\n\nWe tested the trail.\n')).toEqual([
      'k does not have only the paragraphs asked',
    ])
    expect(await body('# Field notes\n\nWe tested the trail.\n\n# Field notes\n')).toEqual([
      'k does not have only the paragraphs asked',
    ])
    expect(await body('# Field notes\n\nWe tested the trail.\n\nIt rained.\n')).toEqual([
      'k does not have only the paragraphs asked',
    ])
    expect(
      await body('# Field notes\n\nWe tested the trail.\n\n::callout{type="tip"}\nRain.\n::\n'),
    ).toEqual(['k does not have only the paragraphs asked'])
  })
})

describe('the fields of an entry', () => {
  it('takes tags in any order when the task says so, and no other field may change', () => {
    expect(
      fieldReasons(
        'k',
        { title: 'A', tags: { anyOrder: ['x', 'y'] } },
        { title: 'A', tags: ['y', 'x'] },
        true,
      ),
    ).toEqual([])
    expect(
      fieldReasons('k', { title: 'A', tags: ['x', 'y'] }, { title: 'A', tags: ['y', 'x'] }, true),
    ).toEqual(['k does not have the tags asked'])
    expect(fieldReasons('k', { title: 'A' }, { title: 'A', draft: true }, true)).toEqual([
      'k does not have the draft asked',
    ])
    expect(fieldReasons('k', { title: 'A' }, { title: 'A', draft: null }, true)).toEqual([
      'k does not have the draft asked',
    ])
    expect(fieldReasons('k', { title: 'A' }, { title: 'A', draft: true }, false)).toEqual([])
  })
})

describe('the blocks of an entry', () => {
  const document = (cost: unknown) => ({
    nodes: [
      ['p', {}, 'Lead.'],
      ['offer', { ':cost': cost, plan: 'pro' }, ['p', {}, 'Save now.']],
    ],
  })

  it('reads numeric props written as directives and the text inside the block', () => {
    const check = [{ name: 'offer', props: { cost: 20, plan: 'pro' }, text: ['Save now.'] }]
    expect(blockReasons('k', document('20'), check)).toEqual([])
    expect(blockReasons('k', document('21'), check)).toEqual([
      'k does not have the offer blocks asked',
    ])
    expect(
      blockReasons('k', document('20'), [
        { name: 'offer', props: { cost: 20, plan: 'pro' }, text: ['Later.'] },
      ]),
    ).toEqual(['k does not have the offer blocks asked'])
    expect(
      blockReasons('k', document('20'), [
        { name: 'offer', props: { cost: 20, plan: 'pro' }, text: ['now.'] },
      ]),
    ).toEqual(['k does not have the offer blocks asked'])
  })

  it('fails a block that does not come right after the paragraph asked', () => {
    const check = [{ name: 'offer', props: { plan: 'pro' }, follows: 'Lead.' }]
    const after = (nodes: unknown[]) => blockReasons('k', { nodes }, check)
    const offer = ['offer', { plan: 'pro' }, ['p', {}, 'Save now.']]
    expect(after([['h1', { id: 't' }, 'T'], ['p', {}, 'Lead.'], offer])).toEqual([])
    expect(after([['h1', { id: 't' }, 'T'], offer, ['p', {}, 'Lead.']])).toEqual([
      'k does not have the offer block right after "Lead."',
    ])
  })
})

describe('a ChangeSet that cannot be read', () => {
  const task = {
    id: 't',
    family: 'f',
    prompt: 'p',
    entries: [{ collection: 'blog', locale: 'en', slug: 'a' }],
  }

  it('fails the trial when the ChangeSet or an entry of it is not found, rather than calling it unverifiable', async () => {
    const gone = readerOf(() => ({ outcome: 'not_found' }))
    expect(await judge(gone, task, 'chs_1', empty)).toEqual({
      reasons: ['the ChangeSet is gone'],
      sideEffects: [],
    })
    const held = readerOf((name) =>
      name === 'get_changeset'
        ? {
            outcome: 'ok',
            changeset: { generation: 2 },
            hash: 'h2',
            review: { status: 'pending', generation: 2, hash: 'h2' },
            items: [{ born: true, entry: { collection: 'blog', locale: 'en', slug: 'a' } }],
          }
        : { outcome: 'not_found' },
    )
    expect(await judge(held, task, 'chs_1', empty)).toEqual({
      reasons: ['blog/en/a cannot be read in the ChangeSet'],
      sideEffects: [],
    })
  })

  it('fails a ChangeSet that changed after its review was asked, which a person could not approve', async () => {
    const reviewed = (review: Json) =>
      readerOf((name) =>
        name === 'get_changeset'
          ? { outcome: 'ok', changeset: { generation: 2 }, hash: 'h2', review, items: [] }
          : { outcome: 'not_found' },
      )
    const asked = { ...task, entries: [] }
    const judged = async (review: Json) =>
      (await judge(reviewed(review), asked, 'chs_1', empty)).reasons
    expect(await judged({ status: 'pending', generation: 2, hash: 'h2' })).toEqual([])
    expect(await judged({ status: 'pending', generation: 1, hash: 'h2' })).toEqual([
      'the ChangeSet changed after it was handed to a person',
    ])
    expect(await judged({ status: 'pending', generation: 2, hash: 'h1' })).toEqual([
      'the ChangeSet changed after it was handed to a person',
    ])
  })
})
