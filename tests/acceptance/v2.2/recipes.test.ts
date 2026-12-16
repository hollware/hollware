import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { OPERATIONS } from '../../../packages/core/src/operations/index.ts'
import {
  agentWith,
  createPlaygroundHarness,
  HOLLWARE_URL,
  seedOwnerToken,
  seedToken,
  SITE_KEY,
} from '../v0.1/support/harness.ts'
import {
  eventually,
  expectOutcome,
  field,
  openSite,
  seenOf,
  type Site,
} from '../v2.0/support/site.ts'

const server = createPlaygroundHarness()
let site: Site

beforeAll(async () => {
  site = await openSite(server)
})

afterAll(async () => {
  await server.close()
})

const SLUG = 'edge-caching-basics'

const ARTICLE = [
  { depth: 0, kind: 'stack', props: { gap: 'lg' } },
  { depth: 1, kind: 'heading', props: { level: 1 }, bind: { field: 'title' } },
  { depth: 1, kind: 'text', props: { tone: 'muted' }, bind: { field: 'description' } },
  { depth: 1, kind: 'slot', props: { name: 'body' }, bind: { body: true } },
  { depth: 1, kind: 'link', bind: { url: '/en/blog/' } },
  { depth: 2, kind: 'text', bind: { text: { en: 'Every post', es: 'Todos los posts' } } },
]

async function openChangeset(title: string): Promise<string> {
  const opened = await site.agent.call('create_changeset', { title })
  return String(field(opened.output, 'changeset', 'id'))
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

function shape(layout: unknown): unknown {
  const nodes = field(layout, 'nodes')
  if (!Array.isArray(nodes)) return layout
  return {
    recipe: field(layout, 'recipe'),
    revision: field(layout, 'revision'),
    nodes: nodes.map((node: unknown) => [
      field(node, 'depth'),
      field(node, 'kind'),
      field(node, 'text') ?? field(node, 'href') ?? field(node, 'slot', 'nodes') ?? null,
    ]),
    unresolved: field(layout, 'unresolved'),
    tags: field(layout, 'tags'),
  }
}

async function overRpc(): Promise<unknown> {
  const read = await (
    await site.rpc()
  ).getEntry(SITE_KEY, 'blog', SLUG, 'en', {
    layout: true,
    formats: ['document'],
  })
  return shape(field(read, 'layout'))
}

async function overHttp(): Promise<unknown> {
  const response = await server.fetch(
    `${HOLLWARE_URL}/v1/blog/en/${SLUG}?layout=true&formats=document`,
    { headers: { authorization: `Bearer ${await seedOwnerToken(server)}` } },
  )
  return [response.status, shape(field(await response.json(), 'layout'))]
}

async function inPreview(changeset: string): Promise<unknown> {
  const link = new URL(
    String((await site.agent.call('preview_changeset', { id: changeset })).output['url']),
  )
  const owner = await seedOwnerToken(server)
  const redeemed = await server.fetch(`${HOLLWARE_URL}/v1/preview/redeem`, {
    method: 'POST',
    headers: { authorization: `Bearer ${owner}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      ticket: link.searchParams.get('hollware-preview'),
      origin: link.origin,
    }),
  })
  const response = await server.fetch(
    `${HOLLWARE_URL}/v1/blog/en/${SLUG}?layout=true&formats=document`,
    {
      headers: {
        authorization: `Bearer ${owner}`,
        'hollware-preview-session': String(field(await redeemed.json(), 'session')),
        'hollware-preview-origin': link.origin,
      },
    },
  )
  const read = shape(field(await response.json(), 'layout'))
  const unresolved = field(read, 'unresolved')
  return [
    response.status,
    Object.assign({}, read, {
      unresolved: Array.isArray(unresolved)
        ? unresolved.map((one: unknown) => field(one, 'reason'))
        : unresolved,
    }),
  ]
}

async function recipe(changeset: string, revision: number, nodes: unknown[] = ARTICLE) {
  return site.agent.call('set_recipe', { changeset, name: 'article', revision, nodes })
}

async function layout(changeset: string, revision: number, recipeName: string | null) {
  return site.agent.call('set_layout', {
    changeset,
    collection: 'blog',
    revision,
    default: recipeName,
    field: null,
  })
}

const LAID_OUT = (revision: number, title: string) => ({
  recipe: 'article',
  revision,
  nodes: [
    [0, 'stack', null],
    [1, 'heading', title],
    [1, 'text', 'What an edge cache keeps, for how long, and how a publish clears it.'],
    [1, 'slot', [0, 9]],
    [1, 'link', '/en/blog/'],
    [2, 'text', 'Every post'],
  ],
  unresolved: [],
  tags: ['site'],
})

describe('AC-2.2-20: a recipe and the layout of a collection reach the site only once a person puts their ChangeSet live', () => {
  it('lays out no entry until then, and then lays out each one over RPC and HTTP', async () => {
    const changeset = await openChangeset('Article layout')
    expectOutcome(await recipe(changeset, 0), 'recorded')
    expectOutcome(await layout(changeset, 0, 'article'), 'recorded')
    const before = [await overRpc(), await overHttp()]
    const inChangeset = await site.agent.call('get_recipe', { name: 'article', changeset })

    await live(changeset)
    const after = await eventually(
      async () => [await overRpc(), await overHttp()],
      (read) => field(read[0], 'recipe') === 'article',
    )

    expect(before).toEqual([null, [200, null]])
    expect(field(inChangeset.output, 'defaultFor')).toEqual(['blog'])
    expect(after).toEqual([
      LAID_OUT(1, 'Edge caching basics'),
      [200, LAID_OUT(1, 'Edge caching basics')],
    ])
  })
})

describe('AC-2.2-21: a recipe another ChangeSet changed first is stale, and a rollback brings it back', () => {
  it('answers conflict to the review of the stale ChangeSet, and the release before lays out with the recipe again', async () => {
    const first = await openChangeset('Shorter article')
    const second = await openChangeset('Other article')
    expectOutcome(await recipe(first, 1, ARTICLE.slice(0, 4)), 'recorded')
    expectOutcome(await recipe(second, 1, ARTICLE.slice(0, 2)), 'recorded')

    const activated = await live(first)
    const changed = await eventually(
      () => overRpc(),
      (read) => field(read, 'revision') === 2,
    )
    const recipes = field(
      (await site.agent.call('get_changeset', { id: second })).output,
      'recipes',
    )
    const asked = await site.agent.call('request_review', { changeset: second })
    const back = await site.person.call('rollback_release', {
      id: field(activated, 'release', 'previousId'),
      seen: (await site.agent.call('list_releases', {})).output['base'],
    })
    const after = await eventually(
      () => overRpc(),
      (read) => field(read, 'revision') === 4,
    )
    expectOutcome(await site.agent.call('abandon_changeset', { id: second }), 'abandoned')

    expect(field(changed, 'nodes')).toEqual(LAID_OUT(2, 'Edge caching basics').nodes.slice(0, 4))
    expect(recipes).toEqual([
      {
        name: 'article',
        change: 'changed',
        revision: 3,
        liveRevision: 2,
        stale: true,
        valueBytes: expect.any(Number),
        valueHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        wasBytes: expect.any(Number),
        wasHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    ])
    expect([asked.output['outcome'], back['outcome']]).toEqual(['conflict', 'rolled_back'])
    expect(after).toEqual(LAID_OUT(4, 'Edge caching basics'))
  })
})

describe('AC-2.2-22: a recipe a collection lays out with stays, and a value of an entry never leads anywhere unsafe', () => {
  it('answers blocked to its deletion with what names it, refuses a script as a link, and leaves out a link a field points elsewhere, in a preview', async () => {
    const changeset = await openChangeset('Without the article')
    const deleted = await site.agent.call('delete_recipe', {
      changeset,
      name: 'article',
      revision: 4,
    })
    const hostile: unknown = await (
      await server.fetch(`${HOLLWARE_URL}/v1/ops/set_recipe`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${await seedOwnerToken(server)}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          changeset,
          name: 'article',
          revision: 4,
          nodes: [
            { depth: 0, kind: 'link', bind: { url: 'javascript:alert(1)' } },
            { depth: 1, kind: 'text', bind: { text: { en: 'Go' } } },
          ],
        }),
      })
    ).json()
    expectOutcome(
      await recipe(changeset, 4, [
        { depth: 0, kind: 'heading', bind: { field: 'title' } },
        { depth: 0, kind: 'link', bind: { field: 'description' } },
        { depth: 1, kind: 'text', bind: { text: { en: 'Go' } } },
      ]),
      'recorded',
    )
    const previewed = await inPreview(changeset)
    const published = await overHttp()
    expectOutcome(await site.agent.call('abandon_changeset', { id: changeset }), 'abandoned')

    expect([deleted.output['outcome'], deleted.output['usedBy']]).toEqual([
      'blocked',
      { collections: ['blog'], entries: [] },
    ])
    expect(field(hostile, 'code')).toBe('invalid_input')
    expect(previewed).toEqual([
      200,
      {
        recipe: 'article',
        revision: 5,
        nodes: [[0, 'heading', 'Edge caching basics']],
        unresolved: ['unsafe'],
        tags: ['site'],
      },
    ])
    expect(published).toEqual([200, LAID_OUT(4, 'Edge caching basics')])
  })
})

describe('AC-2.2-23: a token of layouts:manage alone changes recipes, layouts and block types, and nothing else', () => {
  it('sets a recipe, lists only the writes of recipes, layouts and block types, and is refused every other write', async () => {
    const token = await seedToken(server, { scopes: ['layouts:manage'] })
    const changeset = await openChangeset('Layouts only')
    const set = await agentWith(server, token).call('set_recipe', {
      changeset,
      name: 'card',
      revision: 0,
      nodes: [{ depth: 0, kind: 'heading', bind: { field: 'title' } }],
    })
    const writes = OPERATIONS.filter((operation) => operation.effect !== 'read').map(
      (operation) => operation.name,
    )
    const own = ['delete_block_type', 'delete_recipe', 'set_block_type', 'set_layout', 'set_recipe']
    const others = writes.filter((name) => !own.includes(name))
    const refused: Record<string, unknown> = {}
    for (const name of others) {
      const response = await server.fetch(`${HOLLWARE_URL}/v1/ops/${name}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: '{}',
      })
      refused[name] = field(await response.json(), 'code')
    }
    expectOutcome(await site.agent.call('abandon_changeset', { id: changeset }), 'abandoned')

    expect(set.output['outcome']).toBe('recorded')
    expect(refused).toEqual(Object.fromEntries(others.map((name) => [name, 'insufficient_scope'])))
  })
})

describe('AC-2.2-24: a ChangeSet whose block type and recipe are near their limits reads over both profiles of MCP', () => {
  const props = (letter: string) => ({
    type: 'object',
    additionalProperties: false,
    properties: Object.fromEntries(
      Array.from({ length: 230 }, (_, index) => [
        `p${String(index).padStart(3, '0')}`,
        { type: 'string', description: letter.repeat(1000) },
      ]),
    ),
  })
  const links = (letter: string) =>
    Array.from({ length: 115 }, () => ({
      depth: 0,
      kind: 'link',
      bind: { url: `/${letter.repeat(2000)}` },
    }))
  const wide = (changeset: string, revision: number, letter: string) => [
    site.agent.call('set_block_type', {
      changeset,
      name: 'wide',
      revision,
      props: props(letter),
      allowedIn: { collections: ['blog'], topLevel: true },
    }),
    site.agent.call('set_recipe', { changeset, name: 'wide', revision, nodes: links(letter) }),
  ]
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
  const summary = (value: unknown) =>
    Array.isArray(value) ? value.map((one: unknown) => Object.keys(Object(one)).toSorted()) : value
  const BLOCK_HASH = '1112b404158bfe4f333ec5882c76d8119bcb51dc85153ed68cd79e17534cfa3b'
  const BLOCK_WAS_HASH = '43ca98616be3139e94c73f5a817b319ffcdeab35e02c9d6f97fc554d5f0a9dc6'
  const KEYS = [
    'change',
    'liveRevision',
    'name',
    'revision',
    'stale',
    'valueBytes',
    'valueHash',
    'wasBytes',
    'wasHash',
  ]
  const whole = (definition: unknown) => {
    const value = field(definition, 'value')
    const was = field(definition, 'was')
    const first = (one: unknown) =>
      field(one, 'props', 'properties', 'p000', 'description') ??
      field(Object(field(one, 'nodes'))[0], 'bind', 'url')
    return [
      field(definition, 'kind'),
      String(first(value)).slice(-1),
      String(first(was)).slice(-1),
      field(definition, 'valueBytes'),
      bytes(value) > 200_000,
    ]
  }

  it('lists what each becomes by size and hash, and gives each whole by name, at the generation it was listed', async () => {
    const first = await openChangeset('Wide, live')
    for (const set of wide(first, 0, 'a')) expectOutcome(await set, 'recorded')
    await live(first)
    const proposed = await openChangeset('Wide, proposed')
    for (const set of wide(proposed, 1, 'b')) expectOutcome(await set, 'recorded')
    const editorial = agentWith(server, await seedOwnerToken(server), '/mcp/editorial')

    const full = expectOutcome(await site.agent.call('get_changeset', { id: proposed }), 'ok')
    const compact = expectOutcome(await editorial.call('get_change', { change: proposed }), 'ok')
    const read = field(compact.output, 'result')
    const at = {
      generation: field(full.output, 'changeset', 'generation'),
      hash: full.output['hash'],
    }
    const one = async (kind: string) => [
      field(
        (
          await site.agent.call('get_changeset', {
            id: proposed,
            definition: { kind, name: 'wide', ...at },
          })
        ).output,
        'definition',
      ),
      field(
        (
          await editorial.call('get_change', {
            change: proposed,
            definition: { kind, name: 'wide', ...at },
          })
        ).output,
        'result',
        'definition',
      ),
    ]
    const blocks = await one('blocks')
    const recipes = await one('recipes')

    const listed = (value: unknown) =>
      Array.isArray(value)
        ? value.map((one: unknown) => [
            field(one, 'valueBytes'),
            field(one, 'valueHash'),
            field(one, 'wasBytes'),
            field(one, 'wasHash'),
          ])
        : value
    const recipeHash = field(Object(full.output['recipes'])[0], 'valueHash')
    const recipeWas = field(Object(full.output['recipes'])[0], 'wasHash')

    expect([bytes(full.output) < 16_384, bytes(read) < 16_384]).toEqual([true, true])
    expect([
      summary(full.output['blocks']),
      summary(full.output['recipes']),
      summary(field(read, 'blocks')),
      summary(field(read, 'recipes')),
    ]).toEqual([[KEYS], [KEYS], [KEYS], [KEYS]])
    expect([
      listed(full.output['blocks']),
      listed(field(read, 'blocks')),
      listed(full.output['recipes']),
      listed(field(read, 'recipes')),
    ]).toEqual([
      [[239_819, BLOCK_HASH, 239_819, BLOCK_WAS_HASH]],
      [[239_819, BLOCK_HASH, 239_819, BLOCK_WAS_HASH]],
      [[240_845, recipeHash, 240_845, recipeWas]],
      [[240_845, recipeHash, 240_845, recipeWas]],
    ])
    expect([typeof recipeHash, recipeHash === recipeWas]).toEqual(['string', false])
    expect(blocks.map(whole)).toEqual([
      ['blocks', 'b', 'a', 239_819, true],
      ['blocks', 'b', 'a', 239_819, true],
    ])
    expect(recipes.map(whole)).toEqual([
      ['recipes', 'b', 'a', 240_845, true],
      ['recipes', 'b', 'a', 240_845, true],
    ])
  })
})
