import { expect, it } from 'vite-plus/test'

export interface SectionsSite {
  readonly fetch: (path: string) => Promise<{ readonly status: number; text(): Promise<string> }>
  readonly page: string
}

const CONTENTS = /<nav aria-label="Contents"[^>]*>(.*?)<\/nav>/s
const LINK = /<a ([^>]*)>([^<]*)<\/a>/g

function linksOf(html: string) {
  const contents = CONTENTS.exec(html)?.[1] ?? ''
  return [...contents.matchAll(LINK)].map(([, attributes = '', heading = '']) => ({
    heading: heading.trim(),
    id: /href="\?section=(sec_[^"]+)"/.exec(attributes)?.[1] ?? '',
    current: attributes.includes('aria-current="page"'),
  }))
}

export function sectionsSuite(site: SectionsSite): void {
  it('links each section of a post from its table of contents, and renders one section alone', async () => {
    const whole = await (await site.fetch(site.page)).text()
    const links = linksOf(whole)
    const why = links.find(({ heading }) => heading === 'Why it matters')?.id ?? ''
    const one = await site.fetch(`${site.page}?section=${why}`)
    const html = await one.text()
    const unknown = await site.fetch(`${site.page}?section=sec_00000000000000ff`)

    expect([
      links.map(({ heading, id, current }) => [heading, id.length, current]),
      one.status,
      /<h2[^>]*>Why it matters<\/h2>/.test(html),
      html.includes('Keep the slug short'),
      /<h2[^>]*>How it works<\/h2>/.test(html),
      /<h1 id="from-draft-to-published"/.test(html),
      linksOf(html)
        .filter(({ current }) => current)
        .map(({ heading }) => heading),
      unknown.status,
    ]).toEqual([
      [
        ['From draft to published', 20, false],
        ['Why it matters', 20, false],
        ['How it works', 20, false],
      ],
      200,
      true,
      true,
      false,
      false,
      ['Why it matters'],
      404,
    ])
  })
}
