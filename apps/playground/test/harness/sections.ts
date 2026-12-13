import { expect, it } from 'vite-plus/test'
import type { Agent } from './support.ts'

export interface SectionsSite {
  readonly fetch: (path: string) => Promise<{ readonly status: number; text(): Promise<string> }>
  readonly page: string
  readonly agent: () => Agent | undefined
}

const CONTENTS = /<nav aria-label="Contents"[^>]*>(.*?)<\/nav>/s
const LINK = /<a ([^>]*)>([^<]*)<\/a>/g

function linksOf(html: string) {
  const contents = CONTENTS.exec(html)?.[1] ?? ''
  return [...contents.matchAll(LINK)].map(([, attributes = '', heading = '']) => ({
    heading: heading.trim(),
    href: /href="([^"]*)"/.exec(attributes)?.[1] ?? '',
    current: attributes.includes('aria-current="page"'),
  }))
}

async function outlineOf(agent: Agent | undefined) {
  if (agent === undefined) throw new Error('no agent')
  const answer = await agent.call('get_entry', {
    collection: 'blog',
    locale: 'en',
    slug: 'from-draft-to-published',
    outline: true,
  })
  const sections: unknown = Reflect.get(Object(answer.output['entry']), 'sections')
  if (!Array.isArray(sections)) throw new Error(`no outline: ${JSON.stringify(answer.output)}`)
  return sections.map((section) => ({
    id: String(Reflect.get(section, 'id')),
    heading: Reflect.get(section, 'heading'),
    anchor: Reflect.get(section, 'anchor'),
  }))
}

export function sectionsSuite(site: SectionsSite): void {
  it('links each section of a post to the anchor of its heading, and renders one section alone', async () => {
    const outline = await outlineOf(site.agent())
    const why = outline.find(({ heading }) => heading === 'Why it matters')?.id ?? ''
    const whole = await (await site.fetch(site.page)).text()
    const one = await site.fetch(`${site.page}?section=${why}`)
    const html = await one.text()
    const unknown = await site.fetch(`${site.page}?section=sec_00000000000000ff`)

    expect([
      outline
        .filter(({ heading }) => heading !== null)
        .map(({ heading, anchor }) => [heading, anchor]),
      linksOf(whole),
      /<h2 id="why-it-matters"[^>]*>Why it matters<\/h2>/.test(whole),
      one.status,
      /<h2[^>]*>Why it matters<\/h2>/.test(html),
      html.includes('Keep the slug short'),
      /<h2[^>]*>How it works<\/h2>/.test(html),
      /<h1 id="from-draft-to-published"/.test(html),
      linksOf(html)
        .filter(({ current }) => current)
        .map(({ heading, href }) => [heading, href]),
      unknown.status,
    ]).toEqual([
      [
        ['From draft to published', 'from-draft-to-published'],
        ['Why it matters', 'why-it-matters'],
        ['How it works', 'how-it-works'],
      ],
      [
        {
          heading: 'From draft to published',
          href: `${site.page}#from-draft-to-published`,
          current: false,
        },
        { heading: 'Why it matters', href: `${site.page}#why-it-matters`, current: false },
        { heading: 'How it works', href: `${site.page}#how-it-works`, current: false },
      ],
      true,
      200,
      true,
      true,
      false,
      false,
      [['Why it matters', `${site.page}#why-it-matters`]],
      404,
    ])
  })
}
