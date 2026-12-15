import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { createPlaygroundHarness, SITE_KEY } from '../v0.1/support/harness.ts'
import { entryNamed, expectOutcome, field, type Site, openSite } from '../v2.0/support/site.ts'

const server = createPlaygroundHarness()
let site: Site
let source = ''
let translation = ''

beforeAll(async () => {
  site = await openSite(server)
  source = (await entryNamed(site.agent, 'blog', 'es', 'cache-en-el-borde')).id
  translation = (await entryNamed(site.agent, 'blog', 'en', 'edge-caching-basics')).id
})

afterAll(async () => {
  await server.close()
})

async function outdated(): Promise<unknown[]> {
  const overMcp = await site.agent.call('get_entry', {
    collection: 'blog',
    locale: 'en',
    slug: 'edge-caching-basics',
  })
  const overRpc = await (await site.rpc()).getEntry(SITE_KEY, 'blog', 'edge-caching-basics', 'en')
  return [
    field(overMcp.output, 'entry', 'translationOutdated'),
    field(overRpc, 'entry', 'translationOutdated'),
  ]
}

async function compared(against?: 'head'): Promise<unknown[]> {
  const answer = await site.agent.call('compare_translation', {
    id: translation,
    ...(against === undefined ? {} : { against }),
  })
  const sections = field(answer.output, 'sections')
  return [
    field(answer.output, 'aligned'),
    Array.isArray(sections)
      ? sections.map(
          (section) => `${String(field(section, 'change'))} ${String(field(section, 'heading'))}`,
        )
      : sections,
    field(answer.output, 'fields'),
  ]
}

async function save(
  slug: string,
  locale: string,
  edit: (markdown: string) => string,
  more: Record<string, unknown> = {},
  changeset?: string,
): Promise<{ id: string; version: number }> {
  const read = await site.agent.call('get_entry', {
    collection: 'blog',
    locale,
    slug,
    ...(changeset === undefined ? {} : { changeset }),
  })
  const saved = expectOutcome(
    await site.agent.call('update_draft', {
      id: field(read.output, 'entry', 'id'),
      version: field(read.output, 'entry', 'version'),
      markdown: edit(String(field(read.output, 'entry', 'markdown'))),
      ...(changeset === undefined ? {} : { changeset }),
      ...more,
    }),
    'saved',
  )
  return {
    id: String(field(saved.output, 'entry', 'id')),
    version: Number(field(saved.output, 'entry', 'version')),
  }
}

async function publish(draft: { id: string; version: number }): Promise<void> {
  let published = await site.agent.call('publish', draft)
  if (published.output['outcome'] === 'needs_acknowledgement') {
    published = await site.agent.call('publish', {
      ...draft,
      acknowledgeWarnings: field(published.output, 'verdict', 'warnings'),
    })
  }
  expectOutcome(published, 'published')
}

describe('AC-2.2-7: a translation records its source, and is behind only what its source publishes', () => {
  it('tells an agent and a site what the source changed since, until the translation names what it publishes', async () => {
    const written = await site.agent.call('compare_translation', { id: translation })
    const beforeItsSource = await outdated()

    await publish(
      await save('edge-caching-basics', 'en', (markdown) => markdown, {
        translatedFrom: { locale: 'es' },
      }),
    )
    const caughtUp = [await outdated(), await compared()]

    const drafted = await save('cache-en-el-borde', 'es', (markdown) =>
      markdown.replace('## Cómo funciona', '## Cómo funciona hoy'),
    )
    const whileDrafted = [await outdated(), await compared(), await compared('head')]

    await publish(drafted)
    const behind = [await outdated(), await compared()]

    const refreshed = await save(
      'edge-caching-basics',
      'en',
      (markdown) => markdown.replace('## How it works', '## How it works today'),
      { translatedFrom: { locale: 'es' } },
    )
    const refreshedInDraft = await outdated()
    await publish(refreshed)

    expect(field(written.output, 'source', 'locale')).toBe('es')
    expect(field(written.output, 'source', 'from')).toBeNull()
    expect(beforeItsSource).toEqual([false, false])
    expect(caughtUp).toEqual([
      [false, false],
      [true, [], []],
    ])
    expect(whileDrafted).toEqual([
      [false, false],
      [true, [], []],
      [false, ['changed Cómo funciona hoy'], []],
    ])
    expect(behind).toEqual([
      [true, true],
      [false, ['changed Cómo funciona hoy'], []],
    ])
    expect(refreshedInDraft).toEqual([false, true])
    expect(await outdated()).toEqual([false, false])
  })

  it('lists with each entry of a ChangeSet the translations it would leave behind, until the ChangeSet brings them up to date', async () => {
    const created = await site.agent.call('create_changeset', { title: 'Cache' })
    const changeset = String(field(created.output, 'changeset', 'id'))
    const translationsOf = async () => {
      const items = field(
        (await site.agent.call('get_changeset', { id: changeset })).output,
        'items',
      )
      return Array.isArray(items)
        ? Object.fromEntries(
            items.map((item) => [String(field(item, 'entry', 'id')), field(item, 'translations')]),
          )
        : items
    }

    await save(
      'cache-en-el-borde',
      'es',
      (markdown) => markdown.replace('title: Cache en el borde', 'title: La cache en el borde'),
      {},
      changeset,
    )
    const left = await translationsOf()
    await save(
      'edge-caching-basics',
      'en',
      (markdown) => markdown.replace('title: Edge caching basics', 'title: The edge cache'),
      { translatedFrom: { locale: 'es' } },
      changeset,
    )
    const brought = await translationsOf()

    expect(left).toEqual({ [source]: [{ entryId: translation, locale: 'en', outdated: true }] })
    expect(brought).toEqual({
      [source]: [{ entryId: translation, locale: 'en', outdated: false }],
      [translation]: [],
    })
    expect(await outdated()).toEqual([false, false])
  })
})
