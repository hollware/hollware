import { expect, it } from 'vite-plus/test'

import { createClient, HollwareClientError, name } from '../src/index.ts'

it('exports the package name', () => {
  expect(name).toBe('@hollware/client')
})

function overHttp(status: number, body: unknown) {
  const sent: Request[] = []
  const reader = createClient({
    url: 'https://cms.test/',
    token: 'hw_read_token',
    fetch: async (request) => {
      sent.push(request)
      return new Response(JSON.stringify(body), { status })
    },
  })
  return { reader, sent }
}

const NAVIGATION = {
  outcome: 'ok',
  collection: 'my docs',
  locale: 'es',
  groups: [{ name: null, entries: [] }],
}

it('reads a navigation over HTTP from /v1/<collection>/navigation, with the locale and the token', async () => {
  const { reader, sent } = overHttp(200, NAVIGATION)

  const answer = await reader.getNavigation('site', 'my docs', { locale: 'es' })
  await reader.getNavigation('site', 'my docs')

  expect(answer).toEqual(NAVIGATION)
  expect(sent.map((request) => request.url)).toEqual([
    'https://cms.test/v1/my%20docs/navigation?locale=es',
    'https://cms.test/v1/my%20docs/navigation',
  ])
  expect(sent[0]?.headers.get('authorization')).toBe('Bearer hw_read_token')
})

it('turns a refused navigation into an error with its code and fix', async () => {
  const { reader } = overHttp(422, { code: 'output_too_large', message: 'Too many.', fix: 'Page.' })

  const refused = await reader.getNavigation('site', 'docs').then(
    () => null,
    (error: unknown) => error,
  )

  expect(refused).toBeInstanceOf(HollwareClientError)
  expect(refused).toMatchObject({ status: 422, code: 'output_too_large', fix: 'Page.' })
})

const MENU = {
  outcome: 'ok',
  name: 'main',
  locale: 'es',
  revision: 1,
  label: null,
  items: [
    {
      id: 'mni_01JAB3XQ8ZK4M6N2P5R7S9T0VA',
      label: 'Blog',
      href: '/blog/',
      external: false,
      children: [],
    },
  ],
  tags: ['site'],
}

it('reads a menu over HTTP from /v1/site/menus/<name>, in a locale and a version, and not_found for none', async () => {
  const { reader, sent } = overHttp(200, MENU)

  const answer = await reader.getMenu('site', 'main', { locale: 'es', contentVersion: '2.x' })
  const missing = await overHttp(404, { outcome: 'not_found' }).reader.getMenu('site', 'footer')
  const unknown = await overHttp(200, { ...MENU, items: null })
    .reader.getMenu('site', 'main')
    .catch((error: unknown) => error)

  expect([answer, missing]).toEqual([MENU, { outcome: 'not_found' }])
  expect(sent.map((request) => request.url)).toEqual([
    'https://cms.test/v1/site/menus/main?locale=es&contentVersion=2.x',
  ])
  expect(unknown).toBeInstanceOf(HollwareClientError)
  expect(unknown).toMatchObject({ status: 200, code: 'invalid_response' })
})

const ENTRY = { outcome: 'ok', entry: { slug: 'hello', frontmatter: {} } }

it('sends the options of an entry in the url', async () => {
  const { reader, sent } = overHttp(200, ENTRY)

  await reader.getEntry('site', 'blog', 'hello', 'en', { related: true })

  expect(sent[0]?.url).toBe('https://cms.test/v1/blog/en/hello?related=true')
})

it('sends the fields, the sections and the outline of an entry in the url', async () => {
  const { reader, sent } = overHttp(200, ENTRY)

  await reader.getEntry('site', 'blog', 'hello', 'en', {
    fields: ['title', 'date'],
    sections: ['sec_a', 'sec_b'],
  })
  await reader.getEntry('site', 'blog', 'hello', 'en', { outline: true })
  await reader.getEntry('site', 'blog', 'hello', 'en', { layout: true })
  await reader.getEntry('site', 'blog', 'hello', 'en', { layout: false })
  await reader.getEntry('site', 'blog', 'hello', 'en', { blocks: true })

  expect(sent.map((request) => request.url)).toEqual([
    'https://cms.test/v1/blog/en/hello?fields=title%2Cdate&sections=sec_a%2Csec_b',
    'https://cms.test/v1/blog/en/hello?outline=true',
    'https://cms.test/v1/blog/en/hello?layout=true',
    'https://cms.test/v1/blog/en/hello',
    'https://cms.test/v1/blog/en/hello?blocks=true',
  ])
})

it('sends fallback in the url of an entry and of a path only when it is given', async () => {
  const { reader, sent } = overHttp(200, ENTRY)
  const resolved = overHttp(404, { outcome: 'not_found' })

  await reader.getEntry('site', 'blog', 'hello', 'es', { fallback: false })
  await reader.getEntry('site', 'blog', 'hello', 'es', {})
  await resolved.reader.resolvePath('site', '/es/blog/hello/', { fallback: true })
  await resolved.reader.resolvePath('site', '/es/blog/hello/')

  expect([...sent, ...resolved.sent].map((request) => request.url)).toEqual([
    'https://cms.test/v1/blog/es/hello?fallback=false',
    'https://cms.test/v1/blog/es/hello',
    'https://cms.test/v1/resolve?path=%2Fes%2Fblog%2Fhello%2F&fallback=true',
    'https://cms.test/v1/resolve?path=%2Fes%2Fblog%2Fhello%2F',
  ])
})

it('sends fallback in the url of a list, a navigation and a search', async () => {
  const list = overHttp(200, { outcome: 'ok', entries: [], nextCursor: null })
  const navigation = overHttp(200, { outcome: 'ok', collection: 'blog', locale: 'es', groups: [] })
  const found = overHttp(200, { outcome: 'ok', mode: 'fulltext', results: [] })

  await list.reader.listEntries('site', 'blog', { locale: 'es', fallback: false })
  await navigation.reader.getNavigation('site', 'blog', { locale: 'es', fallback: false })
  await found.reader.search('site', 'tide', { locale: 'es', fallback: true })

  expect([...list.sent, ...navigation.sent, ...found.sent].map((request) => request.url)).toEqual([
    'https://cms.test/v1/blog?locale=es&fallback=false',
    'https://cms.test/v1/blog/navigation?locale=es&fallback=false',
    'https://cms.test/v1/search?q=tide&locale=es&fallback=true',
  ])
})

it('sends where as JSON and orderBy as its field and direction in the url of a list', async () => {
  const { reader, sent } = overHttp(200, { outcome: 'ok', entries: [], nextCursor: null })

  await reader.listEntries('site', 'blog', {
    where: { tags: { contains: 'cms' } },
    orderBy: { field: 'date', direction: 'desc' },
  })

  expect(sent[0]?.url).toBe(
    'https://cms.test/v1/blog?where=%7B%22tags%22%3A%7B%22contains%22%3A%22cms%22%7D%7D&orderBy=date&direction=desc',
  )
})

it('refuses an answer whose outcome or fields this client does not know', async () => {
  const answers = [
    { outcome: 'ok' },
    { outcome: 'ok', entry: 'hello' },
    { outcome: 'gone', entry: {} },
  ]
  const errors = await Promise.all(
    answers.map((body) =>
      overHttp(200, body)
        .reader.getEntry('site', 'blog', 'hello', 'en')
        .then(
          () => null,
          (error: unknown) => error,
        ),
    ),
  )
  const navigation = await overHttp(200, { ...NAVIGATION, groups: null })
    .reader.getNavigation('site', 'docs')
    .catch((error: unknown) => error)

  for (const error of [...errors, navigation]) {
    expect(error).toBeInstanceOf(HollwareClientError)
    expect(error).toMatchObject({ status: 200, code: 'invalid_response' })
  }
  expect(
    await overHttp(404, { outcome: 'not_found' }).reader.getEntry('site', 'b', 'x', 'en'),
  ).toEqual({
    outcome: 'not_found',
  })
})

it('sends the version of the content of each read in the url', async () => {
  const { reader, sent } = overHttp(200, ENTRY)
  const version = { contentVersion: '2.x' }

  await reader.getEntry('site', 'docs', 'hello', 'en', version)
  await reader.listEntries('site', 'docs', version).catch(() => null)
  await reader.getTranslations('site', 'docs', 'g1', version).catch(() => null)
  await reader.getNavigation('site', 'docs', version).catch(() => null)
  await reader.search('site', 'edge', version).catch(() => null)
  await reader.listRedirects('site', { collection: 'docs', ...version }).catch(() => null)

  expect(sent.map((request) => request.url)).toEqual([
    'https://cms.test/v1/docs/en/hello?contentVersion=2.x',
    'https://cms.test/v1/docs?contentVersion=2.x',
    'https://cms.test/v1/docs/translations/g1?contentVersion=2.x',
    'https://cms.test/v1/docs/navigation?contentVersion=2.x',
    'https://cms.test/v1/search?q=edge&contentVersion=2.x',
    'https://cms.test/v1/redirects?collection=docs&contentVersion=2.x',
  ])
})
