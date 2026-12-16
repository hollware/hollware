import { OPERATIONS, type OperationByName, type OperationName } from '@hollware/core'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'

import { cross } from '../../src/boundary.ts'
import { compileCandidate } from '../../src/ops/candidate.ts'
import { handlers } from '../../src/ops/index.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import { setUp } from './definition-world.ts'
import { LANDING, PAGES, type RecipeNodes, VERSIONED_PAGES } from './recipe-world.ts'
import { warmUpComark } from './support.ts'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(warmUpComark, 120_000)

const ID = /^rcn_[0-9A-HJKMNP-TV-Z]{26}$/

function crossed<Name extends OperationName>(
  name: Name,
  input: z.input<OperationByName<Name>['input']>,
  context: OperationContext,
): Promise<z.output<OperationByName<Name>['output']>> {
  const spec = OPERATIONS.find((one): one is OperationByName<Name> => one.name === name)
  if (spec === undefined) throw new Error(`no operation ${name}`)
  return cross({ handlers, audit: null }, spec, input, context)
}

async function world(definition: unknown = PAGES) {
  const base = await setUp(definition)
  const call = <Name extends OperationName>(
    name: Name,
    input: z.input<OperationByName<Name>['input']>,
  ) => crossed(name, input, base.context())
  const page = (slug: string, layout: string | null, cta = '/start/') =>
    `---\ntitle: The ${slug}\nctaUrl: ${cta}\n${layout === null ? '' : `layout: ${layout}\n`}---\n\nLead.\n\n## Intro\n\nThe intro.\n`
  const write = async (
    slug: string,
    layout: string | null,
    changeset?: string,
    contentVersion?: string,
  ) => {
    const answer = await call('create_draft', {
      collection: 'pages',
      locale: 'en',
      slug,
      markdown: page(slug, layout),
      ...(changeset === undefined ? {} : { changeset }),
      ...(contentVersion === undefined ? {} : { contentVersion }),
    })
    if (answer.entry === undefined) throw new Error(JSON.stringify(answer))
    return answer
  }
  const landing = async (changeset: string, revision = 0, nodes: RecipeNodes = LANDING) =>
    call('set_recipe', {
      changeset,
      name: 'landing',
      revision,
      label: { en: 'Landing' },
      nodes,
    })
  const select = async (changeset: string, revision = 0, recipe: string | null = 'landing') =>
    call('set_layout', {
      changeset,
      collection: 'pages',
      revision,
      default: recipe,
      field: 'layout',
    })
  const published = async (slug: string, layout: string, contentVersion?: string) => {
    const written = await write(slug, layout, undefined, contentVersion)
    const id = written.entry?.id ?? ''
    await call('publish', { id, version: written.entry?.version ?? 0 })
    return id
  }
  return { ...base, call, write, published, landing, select, page }
}

const COVERED: RecipeNodes = [...LANDING, { depth: 0, kind: 'image', bind: { field: 'cover' } }]

describe('set_recipe, get_recipe and set_layout in a ChangeSet', () => {
  it('records a recipe at revision 1 with an rcn_ id for each node, which only its ChangeSet reads', async () => {
    const w = await world()
    const changeset = await w.opened()

    const set = await w.landing(changeset)
    const outside = await w.call('get_recipe', { name: 'landing' })
    const inside = await w.call('get_recipe', { name: 'landing', changeset })
    const again = await w.landing(changeset)
    const kept = LANDING.map((node, index) => ({ ...node, id: inside.recipe?.nodes[index]?.id }))
    const same = await w.landing(changeset, 1, kept)

    expect(set).toEqual({ outcome: 'recorded', revision: 1 })
    expect(outside).toEqual({ outcome: 'not_found' })
    expect(inside.recipe?.nodes).toEqual(
      LANDING.map((node) => ({ props: {}, ...node, id: expect.stringMatching(ID) })),
    )
    expect(inside.defaultFor).toEqual([])
    expect([again, same]).toEqual([
      { outcome: 'conflict', currentRevision: 1 },
      { outcome: 'unchanged', revision: 1 },
    ])
  })

  it('answers invalid with every problem of a locale, a node id or a token, and refuses a fixed URL the site cannot take', async () => {
    const w = await world()
    const changeset = await w.opened()

    const unknown = await w.call('set_recipe', {
      changeset,
      name: 'landing',
      revision: 0,
      label: { fr: 'Accueil' },
      nodes: [
        {
          id: 'rcn_01JAB3XQ8ZK4M6N2P5R7S9T0VW',
          depth: 0,
          kind: 'text',
          bind: { text: { de: 'Hallo' } },
        },
      ],
    })
    const tokens = await w.call('set_recipe', {
      changeset,
      name: 'landing',
      revision: 0,
      nodes: [
        { depth: 0, kind: 'stack', props: { padding: '12px' } },
        { depth: 1, kind: 'link', bind: { field: 'ctaUrl' } },
        { depth: 2, kind: 'slot' },
      ],
    })

    expect(unknown.problems?.map((problem) => problem.path)).toEqual([
      `sites.${w.key}.recipes.landing.label.fr`,
      `sites.${w.key}.recipes.landing.nodes[0].id`,
      `sites.${w.key}.recipes.landing.nodes[0].bind.text.de`,
    ])
    expect(tokens.problems?.map((problem) => `${problem.path} ${problem.message}`)).toEqual([
      `sites.${w.key}.recipes.landing.nodes[0].props.padding Invalid option: expected one of "none"|"xs"|"sm"|"md"|"lg"|"xl"`,
      `sites.${w.key}.recipes.landing.nodes[2].kind A link holds text, heading and image nodes only.`,
    ])
    await expect(
      w.call('set_recipe', {
        changeset,
        name: 'landing',
        revision: 0,
        nodes: [{ depth: 0, kind: 'button', bind: { url: 'javascript:alert(1)' } }],
      }),
    ).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('selects a recipe for a collection only when the ChangeSet has the recipe and the collection the field', async () => {
    const w = await world()
    const changeset = await w.opened()

    const missing = await w.select(changeset)
    await w.landing(changeset)
    const noField = await w.call('set_layout', {
      changeset,
      collection: 'pages',
      revision: 0,
      default: 'landing',
      field: 'template',
    })
    const set = await w.select(changeset)
    const same = await w.select(changeset, 1)
    const read = await w.call('get_changeset', { id: changeset })
    const recipe = await w.call('get_recipe', { name: 'landing', changeset })

    expect(missing.problems?.map((problem) => problem.message)).toEqual([
      'is "landing", which is no recipe of the site',
    ])
    expect(noField.problems?.map((problem) => problem.path)).toEqual([
      `sites.${w.key}.layouts.pages.field`,
    ])
    expect([set, same]).toEqual([
      { outcome: 'recorded', revision: 1 },
      { outcome: 'unchanged', revision: 1 },
    ])
    expect(recipe.defaultFor).toEqual(['pages'])
    expect([read.recipes, read.layouts]).toEqual([
      [{ name: 'landing', change: 'created', revision: 1, liveRevision: null, stale: false }],
      [{ name: 'pages', change: 'created', revision: 1, liveRevision: null, stale: false }],
    ])
  })

  it('keeps recipes and layouts out of update_site and set_collection, which change the live site', async () => {
    const w = await world()
    const changeset = await w.opened()
    await w.landing(changeset)
    await w.select(changeset)
    await w.live(changeset)
    const structure = await w.call('get_structure', {})
    const { recipes: _recipes, layouts: _layouts, ...definition } = structure.definition

    const changed = await w.call('update_site', {
      version: structure.version ?? 0,
      definition: {
        ...structure.definition,
        layouts: { pages: { revision: 1, default: null, field: null } },
      },
      confirm: true,
    })
    const left = await w.call('update_site', {
      version: structure.version ?? 0,
      definition,
      confirm: true,
    })
    const after = await w.call('describe_site', {})

    expect(changed.problems?.map((problem) => problem.path)).toEqual([`sites.${w.key}.layouts`])
    expect(left.outcome).toBe('unchanged')
    expect(after.site?.layouts).toEqual({
      pages: { revision: 1, default: 'landing', field: 'layout' },
    })
    expect(after.site?.recipes).toEqual(['landing'])
  })

  it('changes the recipes and layouts of a ChangeSet the live site left uncompilable, to mend it', async () => {
    const w = await world()
    const changeset = await w.opened()
    await w.landing(changeset)
    await w.select(changeset)
    const structure = await w.call('get_structure', {})
    const pages = PAGES.collections.pages
    expect(
      await w.call('update_site', {
        version: structure.version ?? 0,
        definition: {
          ...structure.definition,
          collections: {
            pages: {
              ...pages,
              schema: {
                ...pages.schema,
                properties: { title: { type: 'string' }, layout: { type: 'string' } },
              },
            },
          },
        },
        confirm: true,
      }),
    ).toMatchObject({ outcome: 'updated' })

    const deleted = await w.call('delete_recipe', { changeset, name: 'landing', revision: 1 })
    const selected = await w.call('set_layout', {
      changeset,
      collection: 'pages',
      revision: 1,
      default: 'landing',
      field: null,
    })
    const mended = await w.landing(changeset, 1, [
      { depth: 0, kind: 'heading', bind: { field: 'title' } },
    ])

    expect([deleted.outcome, selected.outcome, mended.outcome]).toEqual([
      'blocked',
      'invalid',
      'recorded',
    ])
  })
})

describe('the layout of a collection with versions', () => {
  it('is the layout of every version, set without contentVersion, and holds for the fields of each', async () => {
    const w = await world(VERSIONED_PAGES)
    const changeset = await w.opened()
    await w.landing(changeset)
    await w.call('set_recipe', { changeset, name: 'covered', revision: 0, nodes: COVERED })

    const set = await w.select(changeset)
    const lacking = await w.call('set_layout', {
      changeset,
      collection: 'pages',
      revision: 1,
      default: 'covered',
      field: 'layout',
    })
    const internal = await w
      .call('set_layout', {
        changeset,
        collection: 'pages@2',
        revision: 0,
        default: 'landing',
        field: null,
      })
      .catch((error: unknown) => Reflect.get(Object(error), 'code'))
    await w.live(changeset)
    const described = await w.call('describe_site', {})

    expect(set).toEqual({ outcome: 'recorded', revision: 1 })
    expect(lacking.problems).toEqual([
      {
        path: `sites.${w.key}.layouts.pages.default`,
        message:
          'is "covered", which binds "cover", no field of the version "2.x" of the collection',
        fix: 'Bind fields the collection has, or name another recipe.',
      },
    ])
    expect(internal).toBe('unknown_collection')
    expect(described.site?.layouts).toEqual({
      pages: { revision: 1, default: 'landing', field: 'layout' },
    })
  })
})

describe('the layout a later version inherits', () => {
  it('is invalid when its field is no field of that version', async () => {
    const lean = VERSIONED_PAGES.collections['pages@2']
    const w = await world({
      ...VERSIONED_PAGES,
      collections: {
        ...VERSIONED_PAGES.collections,
        'pages@2': {
          ...lean,
          schema: { type: 'object', properties: { title: { type: 'string' } } },
        },
      },
    })
    const changeset = await w.opened()

    const answer = await w.select(changeset, 0, null)

    expect(answer.problems).toEqual([
      {
        path: `sites.${w.key}.layouts.pages.field`,
        message: 'is "layout", which is no field of the version "2.x" of the collection',
        fix: 'Change it with set_layout in a ChangeSet.',
      },
    ])
  })

  it('is invalid when its default names no recipe, though its first version is deleted', () => {
    const family = VERSIONED_PAGES.contentVersions.pages
    const made = compileCandidate('web', {
      ...VERSIONED_PAGES,
      contentVersions: {
        pages: {
          ...family,
          aliases: { stable: '2.x' },
          versions: {
            ...family.versions,
            pages: { ...family.versions.pages, state: 'deleted', redirectTo: '2.x' },
          },
        },
      },
      layouts: { pages: { revision: 1, default: 'gone', field: null } },
    })

    expect('problems' in made ? made.problems : made).toEqual([
      {
        path: 'sites.web.layouts.pages.default',
        message: 'is "gone", which is no recipe of the site',
        fix: 'Set the recipe with set_recipe first, or name another.',
      },
    ])
  })
})

describe('a recipe that entries name', () => {
  async function changed(...published: ('1.x' | '2.x')[]) {
    const w = await world(VERSIONED_PAGES)
    const first = await w.opened()
    await w.landing(first)
    await w.select(first, 0, null)
    await w.live(first)
    const entries = []
    for (const [index, version] of published.entries()) {
      entries.push(await w.published(`page-${index}`, 'landing', version))
    }
    const second = await w.opened()
    await w.landing(second, 1, COVERED)
    return { entries, asked: await w.call('request_review', { changeset: second }) }
  }

  it('blocks the review of a ChangeSet whose recipe binds a field that the version of an entry naming it lacks', async () => {
    const { entries, asked } = await changed('1.x', '2.x')

    expect([
      asked.outcome,
      asked.failedEntry,
      asked.verdict?.errors.map((error) => [error.contract, error.path, error.params]),
    ]).toEqual([
      'blocked',
      entries[1],
      [['layout-exists', '/frontmatter/layout', { recipe: 'landing', field: 'cover' }]],
    ])
  })

  it('reads the entries naming twelve changed recipes in two store calls a field, and finds the last', async () => {
    const w = await world(VERSIONED_PAGES)
    const names = Array.from({ length: 12 }, (_, n) => `r${String(n + 1).padStart(2, '0')}`)
    const set = async (changeset: string, revision: number, nodes: RecipeNodes) => {
      for (const name of names) {
        await w.call('set_recipe', { changeset, name, revision, nodes })
      }
    }
    const first = await w.opened()
    await set(first, 0, LANDING)
    await w.select(first, 0, null)
    await w.live(first)
    const entry = await w.published('home', 'r12', '2.x')
    const second = await w.opened()
    await set(second, 1, COVERED)
    const context = w.context()
    const calls: string[] = []
    const store = new Proxy(context.store, {
      get(target, property, receiver) {
        if (property !== 'layoutNames') return Reflect.get(target, property, receiver)
        return (...args: Parameters<OperationContext['store']['layoutNames']>) => {
          calls.push(Object.keys(args[1]).join(','))
          return target.layoutNames(...args)
        }
      },
    })

    const asked = await crossed('request_review', { changeset: second }, { ...context, store })

    expect([
      asked.outcome,
      asked.failedEntry,
      asked.verdict?.errors.map((error) => error.params),
      calls,
    ]).toEqual([
      'blocked',
      entry,
      [{ recipe: 'r12', field: 'cover' }],
      ['collections,field,limit,except', 'collections,field,pairs,limit'],
    ])
  })

  it('blocks the activation of an approved ChangeSet once an entry its recipe cannot take names it', async () => {
    const w = await world(VERSIONED_PAGES)
    const first = await w.opened()
    await w.landing(first)
    await w.select(first, 0, null)
    await w.live(first)
    const second = await w.opened()
    await w.landing(second, 1, COVERED)
    const generation = await w.approved(second)
    const entry = await w.published('home', 'landing', '2.x')

    const activated = await w.approver().activateChangeset({ id: second, generation })

    expect([
      activated.outcome,
      activated.failedEntry,
      activated.verdict?.errors.map((error) => error.params),
    ]).toEqual(['blocked', entry, [{ recipe: 'landing', field: 'cover' }]])
  })

  it('lets the review be asked when each entry naming it has the fields it binds', async () => {
    const { asked } = await changed('1.x')

    expect(asked.outcome).toBe('pending_review')
  })

  it('blocks the review of a ChangeSet whose layout lets an entry name a recipe its version cannot take', async () => {
    const w = await world(VERSIONED_PAGES)
    const first = await w.opened()
    await w.landing(first)
    await w.call('set_recipe', { changeset: first, name: 'covered', revision: 0, nodes: COVERED })
    await w.live(first)
    const entry = await w.published('home', 'covered', '2.x')
    const second = await w.opened()
    await w.select(second, 0, null)

    const asked = await w.call('request_review', { changeset: second })

    expect([asked.outcome, asked.failedEntry]).toEqual(['blocked', entry])
  })

  it('leaves a deleted version out, for the layout and for the entries naming the recipe', async () => {
    const w = await world(VERSIONED_PAGES)
    const first = await w.opened()
    await w.landing(first)
    await w.select(first, 0, null)
    await w.live(first)
    await w.published('home', 'landing', '2.x')
    const versions = VERSIONED_PAGES.contentVersions.pages.versions
    const { definition } = await w.call('get_structure', {})
    await w.define(
      {
        ...definition,
        contentVersions: {
          pages: {
            ...VERSIONED_PAGES.contentVersions.pages,
            versions: { ...versions, 'pages@2': { ...versions['pages@2'], state: 'deleted' } },
          },
        },
      },
      2,
    )
    const second = await w.opened()
    await w.landing(second, 1, COVERED)

    const layout = await w.call('set_layout', {
      changeset: second,
      collection: 'pages',
      revision: 1,
      default: 'landing',
      field: 'layout',
    })
    const asked = await w.call('request_review', { changeset: second })

    expect([layout.outcome, asked.outcome]).toEqual(['recorded', 'pending_review'])
  })
})

describe('a publication judged against a recipe a ChangeSet changes meanwhile', () => {
  it('is refused as a conflict, and judged again against the recipe now live', async () => {
    const w = await world(VERSIONED_PAGES)
    const first = await w.opened()
    await w.landing(first)
    await w.select(first, 0, null)
    await w.live(first)
    const written = await w.write('home', null, undefined, '2.x')
    const id = written.entry?.id ?? ''
    await w.call('publish', { id, version: written.entry?.version ?? 0 })
    const updated = await w.call('update_draft', {
      id,
      version: 2,
      markdown: w.page('home', 'landing'),
    })
    const version = updated.entry?.version ?? 0
    const about = (await w.write('about', null, undefined, '2.x')).entry
    const judged = w.context()
    const second = await w.opened()
    await w.landing(second, 1, COVERED)
    await w.live(second)

    const group = [{ id: about?.id ?? '', version: about?.version ?? 0 }]
    const staleGroup = await crossed('publish', { id, version, group }, judged)
    const stale = await crossed('publish', { id, version }, judged)
    const fresh = await w.call('publish', { id, version })

    expect([updated.outcome, staleGroup.outcome, stale.outcome, fresh.outcome]).toEqual([
      'saved',
      'conflict',
      'conflict',
      'blocked',
    ])
  })
})

describe('restore_content_version', () => {
  it('refuses to bring back a publication whose recipe now binds a field its version lacks', async () => {
    const w = await world(VERSIONED_PAGES)
    const first = await w.opened()
    await w.landing(first)
    await w.select(first, 0, null)
    const home = await w.write('home', 'landing', first, '2.x')
    const release = await w.live(first)
    const id = home.entry?.id ?? ''
    const read = await w.call('get_entry', {
      collection: 'pages',
      contentVersion: '2.x',
      locale: 'en',
      slug: 'home',
    })
    const updated = await w.call('update_draft', {
      id,
      version: read.entry?.version ?? 0,
      markdown: w.page('home', null),
    })
    await w.call('publish', { id, version: updated.entry?.version ?? 0 })
    const second = await w.opened()
    await w.landing(second, 1, COVERED)
    await w.live(second)

    const restored = await crossed(
      'restore_content_version',
      { collection: 'pages', contentVersion: '2.x', release: release.id },
      w.context(w.person),
    ).catch((error: unknown) => [
      Reflect.get(Object(error), 'code'),
      Reflect.get(Object(error), 'message'),
    ])

    expect(restored).toEqual([
      'conflict',
      `The entry ${id} would go back to a revision whose layout does not hold: The recipe "landing" binds "cover", which is no field of the collection.`,
    ])
  })
})

describe('two layouts the live site holds broken', () => {
  const broken = (layout: { readonly default: string | null; readonly field: string | null }) => ({
    ...PAGES,
    collections: {
      ...PAGES.collections,
      posts: {
        ...PAGES.collections.pages,
        routes: { en: '/posts/:slug/', es: '/es/posts/:slug/' },
      },
    },
    layouts: { pages: { revision: 1, ...layout }, posts: { revision: 1, ...layout } },
  })

  it('are repaired one set_layout at a time, and the ChangeSet goes to review only once both hold', async () => {
    const w = await world(broken({ default: 'gone', field: null }))
    const changeset = await w.opened()
    const none = { changeset, revision: 1, default: null, field: null }

    const first = await w.call('set_layout', { ...none, collection: 'pages' })
    const early = await w.call('request_review', { changeset }).catch((error: unknown) => [
      Reflect.get(Object(error), 'code'),
      String(Reflect.get(Object(error), 'message'))
        .split(': ')
        .at(-1),
    ])
    const second = await w.call('set_layout', { ...none, collection: 'posts' })
    const asked = await w.call('request_review', { changeset })

    expect([first.outcome, early, second.outcome, asked.outcome]).toEqual([
      'recorded',
      [
        'conflict',
        `sites.${w.key}.layouts.posts.default is "gone", which is no recipe of the site.`,
      ],
      'recorded',
      'pending_review',
    ])
  })

  it('refuse an edit that adds a problem of its own while they stand', async () => {
    const w = await world(broken({ default: 'gone', field: null }))
    const changeset = await w.opened()

    const answer = await w.call('set_layout', {
      changeset,
      collection: 'pages',
      revision: 1,
      default: null,
      field: 'kind',
    })

    expect(answer.problems).toEqual([
      {
        path: `sites.${w.key}.layouts.pages.field`,
        message: 'is "kind", which is no field of the collection',
        fix: 'Change it with set_layout in a ChangeSet.',
      },
    ])
  })

  it('let the structure give one of them its field while the other stays broken', async () => {
    const w = await world(broken({ default: null, field: 'kind' }))
    const pages = PAGES.collections.pages
    const kind = {
      ...pages,
      schema: {
        ...pages.schema,
        properties: { ...pages.schema.properties, kind: { type: 'string' } },
      },
    }

    const answer = await w.call('set_collection', {
      version: 1,
      name: 'pages',
      collection: kind,
      confirm: false,
    })

    expect(answer).toEqual({ outcome: 'updated', version: 2 })
  })
})

describe('the layout of a draft', () => {
  it('fails layout-exists when its field names a recipe neither the site nor its ChangeSet has', async () => {
    const w = await world()
    const changeset = await w.opened()
    await w.landing(changeset)
    await w.select(changeset)

    const known = await w.write('home', 'landing', changeset)
    const unknown = await w.write('about', 'gone', changeset)

    expect(known.verdict?.errors).toEqual([])
    expect(
      unknown.verdict?.errors.map((error) => [error.contract, error.path, error.params]),
    ).toEqual([['layout-exists', '/frontmatter/layout', { recipe: 'gone' }]])
  })
})

describe('delete_recipe', () => {
  it('answers blocked while an entry of a later version of the collection names it', async () => {
    const w = await world(VERSIONED_PAGES)
    const first = await w.opened()
    await w.landing(first)
    await w.select(first, 0, null)
    await w.live(first)
    const entry = await w.published('home', 'landing', '2.x')
    const second = await w.opened()

    const deleted = await w.call('delete_recipe', {
      changeset: second,
      name: 'landing',
      revision: 1,
    })

    expect(deleted).toEqual({ outcome: 'blocked', usedBy: { collections: [], entries: [entry] } })
  })

  it('answers blocked while a layout default or an entry the ChangeSet would publish names it, and records once neither does', async () => {
    const w = await world()
    const first = await w.opened()
    await w.landing(first)
    await w.call('set_recipe', {
      changeset: first,
      name: 'plain',
      revision: 0,
      nodes: [{ depth: 0, kind: 'slot', bind: { body: true } }],
    })
    await w.select(first, 0, 'plain')
    await w.live(first)
    const named = await w.write('home', 'landing')
    await w.call('publish', { id: named.entry?.id ?? '', version: named.entry?.version ?? 0 })
    const second = await w.opened()

    const byEntry = await w.call('delete_recipe', {
      changeset: second,
      name: 'landing',
      revision: 1,
    })
    const byDefault = await w.call('delete_recipe', {
      changeset: second,
      name: 'plain',
      revision: 1,
    })
    const read = await w.call('get_entry', { collection: 'pages', locale: 'en', slug: 'home' })
    await w.call('update_fields', {
      id: named.entry?.id ?? '',
      changeset: second,
      fields: { layout: { hash: read.entry?.fieldHashes?.['layout'] ?? null, value: 'plain' } },
    })
    const freed = await w.call('delete_recipe', { changeset: second, name: 'landing', revision: 1 })

    expect(byEntry).toEqual({
      outcome: 'blocked',
      usedBy: { collections: [], entries: [named.entry?.id] },
    })
    expect(byDefault).toEqual({
      outcome: 'blocked',
      usedBy: { collections: ['pages'], entries: [] },
    })
    expect(freed).toEqual({ outcome: 'recorded' })
  })

  it('blocks the review of a ChangeSet that deletes a recipe an entry published since names', async () => {
    const w = await world()
    const first = await w.opened()
    await w.landing(first)
    await w.call('set_recipe', {
      changeset: first,
      name: 'plain',
      revision: 0,
      nodes: [{ depth: 0, kind: 'slot', bind: { body: true } }],
    })
    await w.select(first, 0, 'plain')
    await w.live(first)
    const second = await w.opened()
    await w.call('delete_recipe', { changeset: second, name: 'landing', revision: 1 })
    const named = await w.write('home', 'landing')
    await w.call('publish', { id: named.entry?.id ?? '', version: named.entry?.version ?? 0 })

    const asked = await w.call('request_review', { changeset: second })

    expect([
      asked.outcome,
      asked.failedEntry,
      asked.verdict?.errors.map((error) => error.contract),
    ]).toEqual(['blocked', named.entry?.id, ['layout-exists']])
  })

  it('blocks the activation of an approved ChangeSet that deletes a recipe an entry published since names', async () => {
    const w = await world()
    const first = await w.opened()
    await w.landing(first)
    await w.select(first, 0, null)
    await w.live(first)
    const second = await w.opened()
    await w.call('delete_recipe', { changeset: second, name: 'landing', revision: 1 })
    const generation = await w.approved(second)
    const named = await w.write('home', 'landing')
    await w.call('publish', { id: named.entry?.id ?? '', version: named.entry?.version ?? 0 })

    const activated = await w.approver().activateChangeset({ id: second, generation })

    expect([activated.outcome, activated.failedEntry]).toEqual(['blocked', named.entry?.id])
  })
})

describe('a recipe another ChangeSet put live first', () => {
  it('makes the ChangeSet that set it stale, whose review answers conflict, and a rollback brings the old one back', async () => {
    const w = await world()
    const first = await w.opened()
    await w.landing(first)
    const release = await w.live(first)
    const mine = await w.opened()
    const theirs = await w.opened()
    await w.landing(mine, 1, [{ depth: 0, kind: 'slot', bind: { body: true } }])
    await w.landing(theirs, 1, [{ depth: 0, kind: 'spacer', props: { size: 'xl' } }])
    await w.live(theirs)

    const read = await w.call('get_changeset', { id: mine })
    const asked = await w.call('request_review', { changeset: mine })
    const { base } = await w.writer().listReleases({})
    const back = await w.approver().rollbackRelease({ id: release.id, seen: base })
    const restored = await w.call('get_recipe', { name: 'landing' })

    expect(read.recipes).toEqual([
      { name: 'landing', change: 'changed', revision: 2, liveRevision: 3, stale: true },
    ])
    expect(asked.outcome).toBe('conflict')
    expect(back.outcome).toBe('rolled_back')
    expect(restored.recipe?.nodes.map((node) => node.kind)).toEqual(
      LANDING.map((node) => node.kind),
    )
    expect(restored.recipe?.revision).toBe(4)
  })
})
