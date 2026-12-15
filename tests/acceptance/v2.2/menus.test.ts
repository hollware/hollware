import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import {
  createPlaygroundHarness,
  HOLLWARE_URL,
  seedOwnerToken,
  SITE_KEY,
} from '../v0.1/support/harness.ts'
import {
  entryNamed,
  eventually,
  expectOutcome,
  field,
  seenOf,
  type Site,
  openSite,
} from '../v2.0/support/site.ts'

const server = createPlaygroundHarness()
let site: Site
let cuenta = ''
let cache = ''

beforeAll(async () => {
  site = await openSite(server)
  cuenta = (await entryNamed(site.agent, 'help', 'es', 'cuenta')).id
  cache = (await entryNamed(site.agent, 'blog', 'es', 'cache-en-el-borde')).id
})

afterAll(async () => {
  await server.close()
})

function tree(items: unknown): unknown[] {
  return Array.isArray(items)
    ? items.map((item) => {
        const children = tree(field(item, 'children'))
        return [
          field(item, 'label'),
          field(item, 'href'),
          ...(children.length > 0 ? [children] : []),
        ]
      })
    : []
}

function shown(answer: unknown): unknown {
  return field(answer, 'outcome') === 'ok'
    ? { revision: field(answer, 'revision'), items: tree(field(answer, 'items')) }
    : answer
}

async function overRpc(locale: string): Promise<unknown> {
  return shown(await (await site.rpc()).getMenu(SITE_KEY, 'main', { locale }))
}

async function overHttp(
  locale: string,
  headers: Record<string, string> = {},
): Promise<[number, unknown]> {
  const response = await server.fetch(`${HOLLWARE_URL}/v1/site/menus/main?locale=${locale}`, {
    headers: { authorization: `Bearer ${await seedOwnerToken(server)}`, ...headers },
  })
  return [response.status, shown(await response.json())]
}

async function openChangeset(title: string): Promise<string> {
  const opened = await site.agent.call('create_changeset', { title })
  return String(field(opened.output, 'changeset', 'id'))
}

async function setMain(changeset: string, revision: number, items: unknown[]) {
  return expectOutcome(
    await site.agent.call('set_menu', { changeset, name: 'main', revision, items }),
    'recorded',
  )
}

async function live(changeset: string): Promise<Record<string, unknown>> {
  const asked = expectOutcome(
    await site.agent.call('request_review', { changeset }),
    'pending_review',
  )
  const seen = await seenOf(site.agent, changeset)
  const approved = await site.person.call('approve_review', {
    id: field(asked.output, 'changesetReview', 'id'),
    seen,
  })
  if (approved['outcome'] !== 'approved') throw new Error(JSON.stringify(approved))
  const activated = await site.person.call('activate_changeset', {
    id: changeset,
    generation: seen['generation'],
  })
  if (activated['outcome'] !== 'activated') throw new Error(JSON.stringify(activated))
  return activated
}

const MAIN = () => [
  { depth: 0, label: { es: 'Ayuda', en: 'Help' }, link: null },
  { depth: 1, link: { entry: cuenta } },
  { depth: 0, link: { entry: cache } },
  { depth: 0, label: { es: 'Contacto', en: 'Contact' }, link: { url: 'mailto:hola@example.com' } },
]

const ES = {
  revision: 1,
  items: [
    ['Ayuda', null, [['Cuenta', '/ayuda/cuenta/']]],
    ['Cache en el borde', '/blog/cache-en-el-borde/'],
    ['Contacto', 'mailto:hola@example.com'],
  ],
}

const EN = {
  revision: 1,
  items: [
    ['Edge caching basics', '/en/blog/edge-caching-basics/'],
    ['Contact', 'mailto:hola@example.com'],
  ],
}

describe('AC-2.2-1: a menu an agent sets in a ChangeSet reaches the site only once a person puts it live', () => {
  it('serves nothing of it until then, and then serves it in each locale over RPC and HTTP', async () => {
    const changeset = await openChangeset('Menú principal')
    await setMain(changeset, 0, MAIN())
    const before = [await overRpc('es'), (await overHttp('es'))[0]]
    const inChangeset = await site.agent.call('get_menu', { name: 'main', changeset })

    await live(changeset)
    const after = await eventually(
      async () => [await overRpc('es'), await overRpc('en'), await overHttp('es')],
      (read) => field(read[0], 'revision') === 1,
    )

    expect(before).toEqual([{ outcome: 'not_found' }, 404])
    expect(field(inChangeset.output, 'outcome')).toBe('ok')
    expect(after).toEqual([ES, EN, [200, ES]])
  })
})

describe('AC-2.2-2: a ChangeSet that would leave a menu linking to a page off the site goes nowhere', () => {
  it('answers blocked with the item, at its review and its activation', async () => {
    const changeset = await openChangeset('Sin la cuenta')
    expectOutcome(await site.agent.call('unpublish', { id: cuenta, changeset }), 'unpublished')
    const item = field(
      (await site.agent.call('get_menu', { name: 'main' })).output,
      'menu',
      'items',
    )
    const linking = Array.isArray(item) ? field(item[1], 'id') : null

    const asked = await site.agent.call('request_review', { changeset })
    const activated = await site.person.call('activate_changeset', {
      id: changeset,
      generation: (await seenOf(site.agent, changeset))['generation'],
    })
    expectOutcome(await site.agent.call('abandon_changeset', { id: changeset }), 'abandoned')

    const menuLinks = [{ menu: 'main', item: linking, entry: cuenta }]
    expect([asked.output['outcome'], asked.output['menuLinks']]).toEqual(['blocked', menuLinks])
    expect([activated['outcome'], activated['menuLinks']]).toEqual(['blocked', menuLinks])
    expect(await overRpc('es')).toEqual(ES)
  })
})

describe('AC-2.2-3: a menu another ChangeSet changed first is stale, and a rollback brings a menu back', () => {
  it('answers conflict to the review of the stale ChangeSet, and the release before serves the menu again', async () => {
    const first = await openChangeset('Sin contacto')
    const second = await openChangeset('Soporte')
    await setMain(first, 1, MAIN().slice(0, 3))
    await setMain(second, 1, [{ ...MAIN()[0], label: { es: 'Soporte' } }, ...MAIN().slice(1)])

    const activated = await live(first)
    const changed = await eventually(
      () => overRpc('es'),
      (read) => field(read, 'revision') === 2,
    )
    const menus = field((await site.agent.call('get_changeset', { id: second })).output, 'menus')
    const asked = await site.agent.call('request_review', { changeset: second })
    const back = await site.person.call('rollback_release', {
      id: field(activated, 'release', 'previousId'),
      seen: (await site.agent.call('list_releases', {})).output['base'],
    })
    const after = await eventually(
      () => overRpc('es'),
      (read) => field(read, 'revision') === 4,
    )
    expectOutcome(await site.agent.call('abandon_changeset', { id: second }), 'abandoned')

    expect(changed).toEqual({ revision: 2, items: ES.items.slice(0, 2) })
    expect(menus).toEqual([
      { name: 'main', change: 'changed', revision: 3, liveRevision: 2, stale: true },
    ])
    expect(asked.output['outcome']).toBe('conflict')
    expect(back['outcome']).toBe('rolled_back')
    expect(after).toEqual({ ...ES, revision: 4 })
  })
})

describe('AC-2.2-4: a menu follows the pages it links, and a preview shows the menu of its ChangeSet', () => {
  it('leads to the path an entry moves to with no change to the menu, and to the items a ChangeSet sets in its preview only', async () => {
    const moving = await entryNamed(site.agent, 'help', 'es', 'cuenta')
    expectOutcome(await site.agent.call('move_entry', { ...moving, slug: 'mi-cuenta' }), 'moved')
    const moved = await eventually(
      () => overRpc('es'),
      (read) => JSON.stringify(read).includes('/ayuda/mi-cuenta/'),
    )

    const changeset = await openChangeset('Novedades')
    await setMain(changeset, 4, [
      ...MAIN(),
      { depth: 0, label: { es: 'Blog' }, link: { path: '/blog/' } },
    ])
    const link = new URL(
      String((await site.agent.call('preview_changeset', { id: changeset })).output['url']),
    )
    const redeemed = await server.fetch(`${HOLLWARE_URL}/v1/preview/redeem`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${await seedOwnerToken(server)}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        ticket: link.searchParams.get('hollware-preview'),
        origin: link.origin,
      }),
    })
    const session = String(field(await redeemed.json(), 'session'))
    const previewed = await overHttp('es', {
      'hollware-preview-session': session,
      'hollware-preview-origin': link.origin,
    })
    const published = await overHttp('es')
    expectOutcome(await site.agent.call('abandon_changeset', { id: changeset }), 'abandoned')

    const items = [['Ayuda', null, [['Cuenta', '/ayuda/mi-cuenta/']]], ...ES.items.slice(1)]
    expect(moved).toEqual({ revision: 4, items })
    expect(previewed).toEqual([200, { revision: 5, items: [...items, ['Blog', '/blog/']] }])
    expect(published).toEqual([200, { revision: 4, items }])
  })
})

describe('AC-2.2-5: an entry a live menu links stays published', () => {
  it('answers blocked to its unpublish, with the item that links to it', async () => {
    const item = field(
      (await site.agent.call('get_menu', { name: 'main' })).output,
      'menu',
      'items',
    )

    const unpublished = await site.agent.call('unpublish', { id: cuenta })
    const still = await (await site.rpc()).getEntry(SITE_KEY, 'help', 'mi-cuenta', 'es')

    expect([unpublished.output['outcome'], unpublished.output['menus']]).toEqual([
      'blocked',
      [{ name: 'main', item: Array.isArray(item) ? field(item[1], 'id') : null }],
    ])
    expect(field(still, 'entry', 'status')).toBe('published')
  })
})

describe('AC-2.2-12: the revisions of a menu hold through its ChangeSets and their rollback', () => {
  it('keeps fresh a menu saved twice, makes stale its deletion over a later change, and brings it back at a revision none had', async () => {
    const twice = await openChangeset('Dos veces')
    const deleting = await openChangeset('Sin menú')
    const first = await setMain(twice, 4, MAIN().slice(0, 3))
    const second = await setMain(twice, Number(first.output['revision']), MAIN().slice(0, 2))
    expectOutcome(
      await site.agent.call('delete_menu', { changeset: deleting, name: 'main', revision: 4 }),
      'recorded',
    )

    const activated = await live(twice)
    const changed = await eventually(
      () => overRpc('es'),
      (read) => field(read, 'revision') === 7,
    )
    const stale = field((await site.agent.call('get_changeset', { id: deleting })).output, 'menus')
    const asked = await site.agent.call('request_review', { changeset: deleting })
    const back = await site.person.call('rollback_release', {
      id: field(activated, 'release', 'previousId'),
      seen: (await site.agent.call('list_releases', {})).output['base'],
    })
    const restored = await eventually(
      () => overRpc('es'),
      (read) => field(read, 'revision') === 8,
    )
    expectOutcome(await site.agent.call('abandon_changeset', { id: deleting }), 'abandoned')

    const items = [['Ayuda', null, [['Cuenta', '/ayuda/mi-cuenta/']]], ...ES.items.slice(1)]
    expect([first.output['revision'], second.output['revision']]).toEqual([6, 7])
    expect(changed).toEqual({ revision: 7, items: items.slice(0, 1) })
    expect(stale).toEqual([
      { name: 'main', change: 'deleted', revision: null, liveRevision: 7, stale: true },
    ])
    expect([asked.output['outcome'], back['outcome']]).toEqual(['conflict', 'rolled_back'])
    expect(restored).toEqual({ ...ES, revision: 8 })
  })
})
