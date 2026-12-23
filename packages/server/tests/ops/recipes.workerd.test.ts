import {
  CHANGESET_REVIEW_SCOPES,
  HollwareError,
  OPERATIONS,
  type OperationByName,
  type OperationName,
} from '@hollware/core'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'

import { cross } from '../../src/boundary.ts'
import { compileCandidate } from '../../src/ops/candidate.ts'
import { generationOf } from '../../src/ops/generation.ts'
import { allHandlers } from '../../src/ops/index.ts'
import { reviewDigest } from '../../src/ops/review-target.ts'
import { runDueActivations } from '../../src/schedule/run.ts'
import { jobStep } from '../../src/site/jobs.ts'
import type { SiteStore } from '../../src/site/object.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import type { Principal } from '../../src/auth/types.ts'
import { setUp } from './definition-world.ts'
import { LANDING, PAGES, type RecipeNodes, VERSIONED_PAGES } from './recipe-world.ts'
import { warmUpComark } from './support.ts'

const handlers = allHandlers()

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
  const landing = async (
    changeset: string,
    revision = 0,
    nodes: RecipeNodes = LANDING,
    proposal?: number,
  ) =>
    call('set_recipe', {
      changeset,
      name: 'landing',
      revision,
      ...(proposal === undefined ? {} : { proposal }),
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
  const published = async (slug: string, layout: string | null, contentVersion?: string) => {
    const written = await write(slug, layout, undefined, contentVersion)
    const id = written.entry?.id ?? ''
    await call('publish', { id, version: written.entry?.version ?? 0 })
    return id
  }
  return { ...base, call, write, published, landing, select, page }
}

async function widen(w: Awaited<ReturnType<typeof world>>, field: string) {
  const { definition, version } = await w.call('get_structure', {})
  const pages = definition.collections['pages'] ?? PAGES.collections.pages
  const schema = { ...PAGES.collections.pages.schema, ...pages.schema }
  const answer = await w.call('set_collection', {
    version,
    name: 'pages',
    collection: {
      ...pages,
      schema: { ...schema, properties: { ...schema.properties, [field]: { type: 'string' } } },
    },
    confirm: false,
  })
  if (answer.outcome !== 'updated') throw new Error(JSON.stringify(answer))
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
    const at = { generation: read.changeset?.generation ?? -1, hash: read.hash ?? '' }
    const whole = await Promise.all([
      w.call('get_changeset', {
        id: changeset,
        definition: { kind: 'layouts', name: 'pages', ...at },
      }),
      w.call('get_changeset', {
        id: changeset,
        definition: { kind: 'recipes', name: 'landing', ...at },
      }),
      w.call('get_changeset', {
        id: changeset,
        definition: { kind: 'blocks', name: 'landing', ...at },
      }),
      w.call('get_changeset', {
        id: changeset,
        definition: {
          kind: 'layouts',
          name: 'pages',
          generation: at.generation,
          hash: '0'.repeat(64),
        },
      }),
      w.call('get_changeset', {
        id: changeset,
        definition: {
          kind: 'layouts',
          name: 'pages',
          generation: at.generation + 1,
          hash: at.hash,
        },
      }),
    ])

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
    const pages = {
      name: 'pages',
      change: 'created',
      revision: 1,
      liveRevision: null,
      stale: false,
      valueBytes: 51,
      valueHash: 'b520df1b004ad00375ca85473806178cb5deeb3b07c378fa0d371d657478536b',
      wasBytes: null,
      wasHash: null,
    }
    expect(read.layouts).toEqual([pages])
    expect(
      read.recipes?.map(({ name, change, wasBytes, wasHash }) => [name, change, wasBytes, wasHash]),
    ).toEqual([['landing', 'created', null, null]])
    expect(whole.map((answer) => [answer.outcome, Object.keys(answer).toSorted()])).toEqual([
      ['ok', ['base', 'changeset', 'definition', 'digest', 'hash', 'outcome']],
      ['ok', ['base', 'changeset', 'definition', 'digest', 'hash', 'outcome']],
      ['ok', ['base', 'changeset', 'definition', 'digest', 'hash', 'outcome']],
      ['conflict', ['outcome']],
      ['conflict', ['outcome']],
    ])
    expect(whole.slice(0, 3).map((answer) => answer.definition)).toEqual([
      {
        ...pages,
        kind: 'layouts',
        value: { revision: 1, default: 'landing', field: 'layout' },
        was: null,
      },
      { ...read.recipes?.[0], kind: 'recipes', value: recipe.recipe, was: null },
      null,
    ])
  })

  it('gives whole the recipe it is asked for by name, among the others of the ChangeSet', async () => {
    const w = await world()
    const changeset = await w.opened()
    await w.landing(changeset)
    await w.call('set_recipe', {
      changeset,
      name: 'teaser',
      revision: 0,
      label: { en: 'Teaser' },
      nodes: [{ depth: 0, kind: 'spacer', props: { size: 'xl' } }],
    })
    const read = await w.call('get_changeset', { id: changeset })
    const at = { generation: read.changeset?.generation ?? -1, hash: read.hash ?? '' }

    const teaser = await w.call('get_changeset', {
      id: changeset,
      definition: { kind: 'recipes', name: 'teaser', ...at },
    })

    expect(read.recipes?.map((recipe) => recipe.name)).toEqual(['landing', 'teaser'])
    expect([
      teaser.definition?.name,
      Reflect.get(Object(teaser.definition?.value), 'label'),
      teaser.definition?.valueHash,
    ]).toEqual(['teaser', { en: 'Teaser' }, read.recipes?.[1]?.valueHash])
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

  it('records an edit of a ChangeSet the live site left uncompilable that adds no problem, and the edit that mends it', async () => {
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
      'recorded',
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

  it('reads the entries naming twelve changed recipes in one store call a field, and finds the last', async () => {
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
          calls.push(Object.keys(args[1]).sort().join(','))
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
    ]).toEqual(['blocked', entry, [{ recipe: 'r12', field: 'cover' }], ['held,limit,scopes']])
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
  it('is judged again against the recipe now live, and blocked by it', async () => {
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
      'blocked',
      'blocked',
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

  it('let a ChangeSet that repairs one of them go to review while the other stays broken', async () => {
    const w = await world(broken({ default: 'gone', field: null }))
    const changeset = await w.opened()
    const none = { changeset, revision: 1, default: null, field: null }

    const first = await w.call('set_layout', { ...none, collection: 'pages' })
    const asked = await w.call('request_review', { changeset })

    expect([first.outcome, asked.outcome]).toEqual(['recorded', 'pending_review'])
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
    const whole = await w.call('get_changeset', {
      id: mine,
      definition: {
        kind: 'recipes',
        name: 'landing',
        generation: read.changeset?.generation ?? -1,
        hash: read.hash ?? '',
      },
    })
    const asked = await w.call('request_review', { changeset: mine })
    const { base } = await w.writer().listReleases({})
    const back = await w.approver().rollbackRelease({ id: release.id, seen: base })
    const restored = await w.call('get_recipe', { name: 'landing' })

    expect(read.recipes).toEqual([
      {
        name: 'landing',
        change: 'changed',
        revision: 2,
        liveRevision: 3,
        stale: true,
        valueBytes: expect.any(Number),
        valueHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        wasBytes: expect.any(Number),
        wasHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    ])
    expect(
      [whole.definition?.value, whole.definition?.was].map((one) => [
        Reflect.get(Object(one), 'revision'),
        Reflect.get(Object(one), 'nodes'),
      ]),
    ).toEqual([
      [2, [{ id: expect.any(String), depth: 0, kind: 'slot', props: {}, bind: { body: true } }]],
      [3, [{ id: expect.any(String), depth: 0, kind: 'spacer', props: { size: 'xl' } }]],
    ])
    expect(asked.outcome).toBe('conflict')
    expect(back.outcome).toBe('rolled_back')
    expect(restored.recipe?.nodes.map((node) => node.kind)).toEqual(
      LANDING.map((node) => node.kind),
    )
    expect(restored.recipe?.revision).toBe(4)
  })
})

describe('a stale recipe that a person of the admin writes', () => {
  it('answers conflict at the revision of the ChangeSet, and records it over the live one with the proposal', async () => {
    const w = await world()
    const first = await w.opened()
    await w.landing(first)
    await w.live(first)
    const mine = await w.opened()
    const theirs = await w.opened()
    await w.landing(mine, 1, [{ depth: 0, kind: 'slot', bind: { body: true } }])
    await w.landing(theirs, 1, [{ depth: 0, kind: 'spacer', props: { size: 'xl' } }])
    await w.live(theirs)
    const nodes: RecipeNodes = [{ depth: 0, kind: 'spacer', props: { size: 'sm' } }]
    const person = (input: z.input<OperationByName<'set_recipe'>['input']>) =>
      crossed('set_recipe', input, w.context(w.person))
    const recipe = { changeset: mine, name: 'landing', label: { en: 'Landing' }, nodes }

    const held = await w.call('get_recipe', { name: 'landing', changeset: mine })

    const refused = await person({ ...recipe, revision: 2 })
    const id = held.recipe?.nodes[0]?.id
    const same = await person({
      ...recipe,
      revision: 2,
      nodes: [{ depth: 0, kind: 'slot', bind: { body: true }, id }],
    })
    const deleted = await crossed(
      'delete_recipe',
      { changeset: mine, name: 'landing', revision: 2 },
      w.context(w.person),
    )
    const missing = await crossed(
      'delete_recipe',
      { changeset: mine, name: 'hero', revision: 1 },
      w.context(w.person),
    )
    const reconciled = await person({ ...recipe, revision: 3, proposal: 2 })
    const recipes = (await w.call('get_changeset', { id: mine })).recipes

    expect([refused, same, deleted, missing, reconciled].map(({ outcome }) => outcome)).toEqual([
      'conflict',
      'conflict',
      'conflict',
      'not_found',
      'recorded',
    ])
    expect([
      refused.currentRevision,
      same.currentRevision,
      deleted.currentRevision,
      reconciled.revision,
      recipes?.map(({ name, change, revision, liveRevision, stale }) => ({
        name,
        change,
        revision,
        liveRevision,
        stale,
      })),
    ]).toEqual([
      2,
      2,
      2,
      4,
      [{ name: 'landing', change: 'changed', revision: 4, liveRevision: 3, stale: false }],
    ])
  })
})

describe('a recipe or layout written again at the revision that is live', () => {
  it('takes what is live as its base, the same value as live included, so the ChangeSet is no more stale', async () => {
    const w = await world()
    const first = await w.opened()
    await w.landing(first)
    await w.select(first)
    await w.live(first)
    const layout = async (
      changeset: string,
      revision: number,
      recipe: string | null,
      proposal?: number,
    ) =>
      w.call('set_layout', {
        changeset,
        collection: 'pages',
        revision,
        ...(proposal === undefined ? {} : { proposal }),
        default: recipe,
        field: recipe === null ? 'layout' : null,
      })
    const mine = await w.opened()
    const theirs = await w.opened()
    await w.landing(mine, 1, [{ depth: 0, kind: 'slot', bind: { body: true } }])
    await layout(mine, 1, 'landing')
    await w.landing(theirs, 1, [{ depth: 0, kind: 'spacer', props: { size: 'xl' } }])
    await layout(theirs, 1, null)
    await w.live(theirs)
    const stale = await w.call('get_changeset', { id: mine })
    const recipe = (await w.call('get_recipe', { name: 'landing' })).recipe
    const nodes = (recipe?.nodes ?? []).map((node) => ({
      id: node.id,
      depth: 0,
      kind: 'spacer' as const,
      props: { size: 'xl' },
    }))

    const unseen = [
      await w.landing(mine, stale.recipes?.[0]?.liveRevision ?? -1, nodes),
      await layout(mine, stale.layouts?.[0]?.liveRevision ?? -1, null),
      await layout(
        mine,
        stale.layouts?.[0]?.revision ?? -1,
        'landing',
        stale.layouts?.[0]?.revision ?? -1,
      ),
      await layout(mine, stale.layouts?.[0]?.revision ?? -1, 'landing', 0),
    ]
    const written = [
      await w.landing(
        mine,
        stale.recipes?.[0]?.liveRevision ?? -1,
        nodes,
        stale.recipes?.[0]?.revision ?? -1,
      ),
      await layout(
        mine,
        stale.layouts?.[0]?.liveRevision ?? -1,
        null,
        stale.layouts?.[0]?.revision ?? -1,
      ),
    ]
    const read = await w.call('get_changeset', { id: mine })
    const asked = await w.call('request_review', { changeset: mine })

    expect([
      stale.recipes?.map((one) => one.stale),
      stale.layouts?.map((one) => one.stale),
      unseen.map((one) => one.outcome),
      written.map((one) => one.outcome),
      read.recipes?.map((one) => one.stale),
      read.layouts?.map((one) => one.stale),
      asked.outcome,
    ]).toEqual([
      [true],
      [true],
      ['conflict', 'conflict', 'unchanged', 'conflict'],
      ['recorded', 'recorded'],
      [false],
      [false],
      'pending_review',
    ])
  })
})

describe('a review grant once another ChangeSet puts the same recipe live', () => {
  it('reads the ChangeSet and its evidence while it is as reviewed, and refuses once the live recipe moved', async () => {
    const w = await world()
    const first = await w.opened()
    await w.landing(first)
    await w.live(first)
    const mine = await w.opened()
    const theirs = await w.opened()
    await w.landing(mine, 1, [{ depth: 0, kind: 'slot', bind: { body: true } }])
    await w.landing(theirs, 1, [{ depth: 0, kind: 'spacer', props: { size: 'xl' } }])
    const asked = await w.call('request_review', { changeset: mine })
    const review = asked.changesetReview
    if (review === undefined) throw new Error(JSON.stringify(asked))
    const held = await generationOf(w.context(), mine)
    if (held === null) throw new Error('no ChangeSet')
    const grant: Principal = {
      kind: 'token',
      userId: w.seeded.userId,
      tokenId: 'agt_01M9PRVZEPNMS2XMNAQMBC5N61',
      site: w.key,
      scopes: [...CHANGESET_REVIEW_SCOPES],
      agent: {
        name: 'reviewer',
        review: null,
        grant: {
          id: 'agt_01M9PRVZEPNMS2XMNAQMBC5N61',
          kind: 'changeset_review',
          agentUserId: w.seeded.userId,
          agent: 'reviewer',
          issuedBy: w.seeded.userId,
          intent: 'Review the ChangeSet',
          scopes: [...CHANGESET_REVIEW_SCOPES],
          expiresAt: '2030-01-01T00:00:00.000Z',
          budget: { operations: null, revisions: null, bytes: null },
          issuedAt: '2026-12-15T12:00:00.000Z',
          target: {
            changeset: mine,
            review: review.id,
            generation: review.generation,
            hash: review.hash,
            snapshot: await reviewDigest(held),
          },
        },
      },
    }
    const settled = (answer: Promise<{ readonly outcome: string }>) =>
      answer.then(
        (done) => done.outcome,
        (error: unknown) =>
          error instanceof HollwareError ? `${error.code}: ${error.message}` : error,
      )
    const reads = () =>
      Promise.all([
        settled(crossed('get_changeset', { id: mine }, w.context(grant))),
        settled(crossed('list_evidence', { changeset: mine }, w.context(grant))),
      ])

    const before = await reads()
    await w.live(theirs)
    const pending = await w.call('get_changeset', { id: mine })
    const after = await reads()

    const refused = `insufficient_scope: This grant reads the ChangeSet ${mine} as it was reviewed, and it has changed since: what it holds, a draft it shows, what the site publishes, its definition or its pending review is no more as it was.`
    expect(before).toEqual(['ok', 'ok'])
    expect([pending.changeset?.generation, pending.review?.id, pending.review?.generation]).toEqual(
      [review.generation, review.id, review.generation],
    )
    expect(pending.hash).not.toBe(review.hash)
    expect(after).toEqual([refused, refused])
  })
})

describe('an entry the live site already holds broken', () => {
  async function brokenHome() {
    const w = await world()
    const first = await w.opened()
    await w.landing(first, 0, COVERED)
    await w.select(first, 0, null)
    await w.live(first)
    const home = await w.published('home', 'landing')
    const { definition, version } = await w.call('get_structure', {})
    const pages = PAGES.collections.pages
    const { cover: _cover, ...properties } = pages.schema.properties
    await w.define(
      {
        ...definition,
        collections: { pages: { ...pages, schema: { ...pages.schema, properties } } },
      },
      version + 1,
    )
    return { w, home }
  }

  it('lets a ChangeSet that breaks no other entry be reviewed and activated, and names it as a warning', async () => {
    const { w, home } = await brokenHome()
    const changeset = await w.opened()
    await w.call('set_recipe', { changeset, name: 'plain', revision: 0, nodes: LANDING })
    const warning = { entry: home, collection: 'pages', recipe: 'landing', field: 'cover' }

    const asked = await w.call('request_review', { changeset })
    const read = await w.call('get_changeset', { id: changeset })
    const seen = {
      generation: read.changeset?.generation ?? -1,
      hash: read.hash ?? '',
      base: read.base ?? { releaseId: null, activationSeq: -1 },
    }
    const decided = await w.approver().approveReview({ id: asked.changesetReview?.id ?? '', seen })
    const activated = await w
      .approver()
      .activateChangeset({ id: changeset, generation: seen.generation })

    expect([
      asked.outcome,
      asked.layoutWarnings,
      decided.outcome,
      activated.outcome,
      activated.layoutWarnings,
    ]).toEqual(['pending_review', [warning], 'approved', 'activated', [warning]])
  })

  it('names it as a warning of a ChangeSet that edits its recipe and leaves it broken', async () => {
    const { w, home } = await brokenHome()
    const changeset = await w.opened()
    const edited = await w.landing(changeset, 1, [...COVERED, { depth: 0, kind: 'spacer' }])

    const asked = await w.call('request_review', { changeset })

    expect([edited.outcome, asked.outcome, asked.layoutWarnings]).toEqual([
      'recorded',
      'pending_review',
      [{ entry: home, collection: 'pages', recipe: 'landing', field: 'cover' }],
    ])
  })

  it('names it as a warning of a structure that gives its recipe one of the fields it lacks', async () => {
    const { w, home } = await brokenHome()
    const { definition, version } = await w.call('get_structure', {})
    const pages = definition.collections['pages']
    const landing = definition.recipes?.['landing']
    const nodes: unknown = Reflect.get(Object(landing), 'nodes')
    if (pages === undefined || !Array.isArray(nodes)) throw new Error('no landing')
    const id = 'rcn_01JAB3XQ8ZK4M6N2P5R7S9T0VW'
    const kind = { id, depth: 0, kind: 'text', props: {}, bind: { field: 'kind' } }
    await w.define(
      { ...definition, recipes: { landing: { ...Object(landing), nodes: [...nodes, kind] } } },
      version + 1,
    )

    const widened = await w.call('set_collection', {
      version: version + 1,
      name: 'pages',
      collection: {
        ...pages,
        schema: {
          ...pages.schema,
          properties: { ...Object(pages.schema['properties']), kind: { type: 'string' } },
        },
      },
      confirm: false,
    })

    expect([widened.outcome, widened.layoutWarnings]).toEqual([
      'updated',
      [{ entry: home, collection: 'pages', recipe: 'landing', field: 'cover' }],
    ])
  })

  it('lets a ChangeSet that only moves it be reviewed, naming its layout as a warning', async () => {
    const { w, home } = await brokenHome()
    const changeset = await w.opened()
    const moved = await w.call('move_entry', { id: home, version: 2, slug: 'start', changeset })

    const asked = await w.call('request_review', { changeset })
    const read = await w.call('get_changeset', { id: changeset, item: home })

    expect([
      moved.outcome,
      asked.outcome,
      read.items?.[0]?.verdict?.errors,
      read.items?.[0]?.verdict?.warnings.map((one) => [one.contract, one.severity, one.params]),
    ]).toEqual([
      'moved',
      'pending_review',
      [],
      [['layout-exists', 'warning', { recipe: 'landing', field: 'cover' }]],
    ])
  })

  it('blocks a ChangeSet that moves it and edits it with the same layout', async () => {
    const { w, home } = await brokenHome()
    const changeset = await w.opened()
    const moved = await w.call('move_entry', { id: home, version: 2, slug: 'start', changeset })
    await w.call('update_draft', {
      id: home,
      version: moved.entry?.version ?? 0,
      changeset,
      markdown: w.page('start', 'landing', '/later/'),
    })

    const asked = await w.call('request_review', { changeset })

    expect([
      asked.outcome,
      asked.failedEntry,
      asked.verdict?.errors.map((one) => one.params),
    ]).toEqual(['blocked', home, [{ recipe: 'landing', field: 'cover' }]])
  })

  it('blocks a ChangeSet that adds a break of its own to it', async () => {
    const { w, home } = await brokenHome()
    const changeset = await w.opened()
    await w.landing(changeset, 1, [
      ...COVERED,
      { depth: 0, kind: 'image', bind: { field: 'gone' } },
    ])

    const asked = await w.call('request_review', { changeset })

    expect([
      asked.outcome,
      asked.failedEntry,
      asked.verdict?.errors.map((error) => error.params),
    ]).toEqual(['blocked', home, [{ recipe: 'landing', field: 'gone' }]])
  })
})

describe('a structure edit under a published layout', () => {
  async function landed() {
    const w = await world()
    const first = await w.opened()
    await w.landing(first)
    await w.select(first, 0, null)
    await w.live(first)
    const { version } = await w.call('get_structure', {})
    const pages = PAGES.collections.pages
    const { ctaUrl: _ctaUrl, ...properties } = pages.schema.properties
    const lean = { ...pages, schema: { ...pages.schema, properties } }
    return { w, version, lean }
  }

  it('is invalid when it drops a field the recipe of a published entry binds, before it asks to confirm', async () => {
    const { w, version, lean } = await landed()
    const home = await w.published('home', 'landing')
    const strict = {
      ...lean,
      schema: {
        ...lean.schema,
        properties: { ...lean.schema.properties, kind: { type: 'string' } },
        required: ['kind'],
      },
    }

    const answer = await w.call('set_collection', {
      version,
      name: 'pages',
      collection: strict,
      confirm: false,
    })

    expect(answer).toEqual({
      outcome: 'invalid',
      problems: [
        {
          path: `sites.${w.key}.collections.pages`,
          message: `would leave the published entry ${home} naming the recipe "landing", which binds "ctaUrl", no field of the collection then`,
          fix: 'Keep the field, or name another recipe in the entry and publish it first.',
        },
      ],
    })
  })

  it('is invalid when an entry naming that recipe is published while it is written', async () => {
    const { w, version, lean } = await landed()
    const written = await w.write('home', 'landing')
    const context = w.context()
    const structure = context.structure
    if (structure === undefined) throw new Error('no structure')
    const store = new Proxy(structure.store, {
      get(target, property, receiver) {
        if (property !== 'write') return Reflect.get(target, property, receiver)
        return async (...args: Parameters<typeof target.write>) => {
          await w.call('publish', {
            id: written.entry?.id ?? '',
            version: written.entry?.version ?? 0,
          })
          return target.write(...args)
        }
      },
    })

    const answer = await crossed(
      'set_collection',
      { version, name: 'pages', collection: lean, confirm: true },
      { ...context, structure: { ...structure, store } },
    )
    const after = await w.call('get_structure', {})

    expect([answer.outcome, after.version]).toEqual(['invalid', version])
  })
})

describe('an activation raced by a write it was not judged against', () => {
  async function racing(
    w: Awaited<ReturnType<typeof world>>,
    changeset: string,
    meanwhile: () => Promise<unknown>,
  ) {
    const generation = await w.approved(changeset)
    const context = w.context(w.person)
    const store = new Proxy(context.store, {
      get(target, property, receiver) {
        if (property !== 'activateChangeset') return Reflect.get(target, property, receiver)
        return async (...args: Parameters<typeof target.activateChangeset>) => {
          await meanwhile()
          return target.activateChangeset(...args)
        }
      },
    })
    return crossed('activate_changeset', { id: changeset, generation }, { ...context, store })
  }
  it('answers conflict when the definition changed meanwhile, for a ChangeSet of recipes', async () => {
    const w = await world()
    const changeset = await w.opened()
    await w.landing(changeset)

    const activated = await racing(w, changeset, () => widen(w, 'kind'))

    expect(activated.outcome).toBe('conflict')
  })

  it('answers conflict when the definition changed meanwhile, for a ChangeSet of content', async () => {
    const w = await world()
    const changeset = await w.opened()
    await w.write('home', null, changeset)

    const activated = await racing(w, changeset, () => widen(w, 'kind'))

    expect(activated.outcome).toBe('conflict')
  })

  it('answers conflict when an entry its recipe cannot take is published meanwhile', async () => {
    const w = await world(VERSIONED_PAGES)
    const first = await w.opened()
    await w.landing(first)
    await w.select(first, 0, null)
    await w.live(first)
    const changeset = await w.opened()
    await w.landing(changeset, 1, COVERED)

    const written = await w.write('home', null, undefined, '2.x')
    const home = written.entry?.id ?? ''
    const initial = await w.call('publish', { id: home, version: written.entry?.version ?? 0 })
    const renamed = async () => {
      const read = await w.call('get_entry', {
        collection: 'pages',
        contentVersion: '2.x',
        locale: 'en',
        slug: 'home',
      })
      const updated = await w.call('update_draft', {
        id: home,
        version: read.entry?.version ?? 0,
        markdown: w.page('home', 'landing'),
      })
      const published = await w.call('publish', { id: home, version: updated.entry?.version ?? 0 })
      if (published.outcome !== 'published') throw new Error(JSON.stringify(published))
    }

    const activated = await racing(w, changeset, renamed)
    const landing = await w.call('get_recipe', { name: 'landing' })

    expect([initial.outcome, activated.outcome, landing.recipe?.revision]).toEqual([
      'published',
      'conflict',
      1,
    ])
  })
})

describe('rollback_release over a recipe an unchanged entry names', () => {
  it('refuses to bring back a recipe that binds a field the collection dropped since', async () => {
    const w = await world()
    const first = await w.opened()
    await w.landing(first, 0, COVERED)
    await w.select(first, 0, null)
    const home = (await w.write('home', 'landing', first)).entry?.id
    const covered = await w.live(first)
    const second = await w.opened()
    await w.landing(second, 1)
    await w.live(second)
    const { version } = await w.call('get_structure', {})
    const pages = PAGES.collections.pages
    const { cover: _cover, ...properties } = pages.schema.properties
    const dropped = await w.call('set_collection', {
      version,
      name: 'pages',
      collection: { ...pages, schema: { ...pages.schema, properties } },
      confirm: true,
    })
    const { base } = await w.writer().listReleases({})

    const back = await crossed(
      'rollback_release',
      { id: covered.id, seen: base },
      w.context(w.person),
    ).catch((error: unknown) => [
      Reflect.get(Object(error), 'code'),
      Reflect.get(Object(error), 'message'),
    ])

    expect([dropped.outcome, back]).toEqual([
      'updated',
      [
        'conflict',
        `The entry ${home} would stay published with a layout that does not hold: The recipe "landing" binds "cover", which is no field of the collection.`,
      ],
    ])
  })
})

describe('a publication judged against a definition that changed since', () => {
  it('is judged again against the definition now live, and published', async () => {
    const w = await world()
    const written = await w.write('home', null)
    const judged = w.context()
    await widen(w, 'kind')

    const answer = await crossed(
      'publish',
      { id: written.entry?.id ?? '', version: written.entry?.version ?? 0 },
      judged,
    )

    expect(answer.outcome).toBe('published')
  })

  it('answers conflict, naming the definition, when it changes at every try', async () => {
    const w = await world()
    const written = await w.write('home', null)
    const context = w.context()
    let tries = 0
    const store = new Proxy(context.store, {
      get(target, property, receiver) {
        if (property !== 'publish') return Reflect.get(target, property, receiver)
        return async (...args: Parameters<typeof target.publish>) => {
          tries += 1
          await widen(w, `kind${tries}`)
          return target.publish(...args)
        }
      },
    })
    const id = written.entry?.id ?? ''

    const answer = await crossed(
      'publish',
      { id, version: written.entry?.version ?? 0 },
      { ...context, store },
    ).catch((error: unknown) => [
      Reflect.get(Object(error), 'code'),
      Reflect.get(Object(error), 'message'),
    ])

    expect([answer, tries]).toEqual([
      [
        'conflict',
        `The definition of the site changed while the publication of ${id} was written, so nothing was.`,
      ],
      3,
    ])
  })
})

describe('the approval of a review judged against a definition that changed since', () => {
  async function asked() {
    const w = await world()
    const home = (await w.write('home', null)).entry
    const about = (await w.write('about', null)).entry
    const review = await w.call('request_review', {
      id: home?.id ?? '',
      version: home?.version ?? 0,
      group: [{ id: about?.id ?? '', version: about?.version ?? 0 }],
    })
    return { w, review: review.review?.id ?? '' }
  }

  it('is judged again against the definition now live, and publishes both', async () => {
    const { w, review } = await asked()
    const judged = w.context(w.person)
    await widen(w, 'kind')

    const approved = await crossed('approve_review', { id: review }, judged)

    expect(approved.outcome).toBe('published')
  })

  it('answers conflict, naming the definition, when it changes at every try', async () => {
    const { w, review } = await asked()
    const context = w.context(w.person)
    let tries = 0
    const store = new Proxy(context.store, {
      get(target, property, receiver) {
        if (property !== 'approveReview') return Reflect.get(target, property, receiver)
        return async (...args: Parameters<typeof target.approveReview>) => {
          tries += 1
          await widen(w, `kind${tries}`)
          return target.approveReview(...args)
        }
      },
    })

    const answer = await crossed('approve_review', { id: review }, { ...context, store }).catch(
      (error: unknown) => [
        Reflect.get(Object(error), 'code'),
        Reflect.get(Object(error), 'message'),
      ],
    )

    expect([answer, tries]).toEqual([
      [
        'conflict',
        `The definition of the site changed while the approval of ${review} was written, so nothing was.`,
      ],
      3,
    ])
  })
})

describe('rollback_release over a version a ChangeSet deleted since', () => {
  it('refuses to serve again a moved entry whose recipe binds a field the deleted version dropped meanwhile', async () => {
    const versions = VERSIONED_PAGES.collections
    const w = await world({
      ...VERSIONED_PAGES,
      collections: {
        ...versions,
        'pages@2': { ...versions['pages@2'], schema: PAGES.collections.pages.schema },
      },
    })
    const first = await w.opened()
    await w.call('set_recipe', { changeset: first, name: 'hero', revision: 0, nodes: COVERED })
    await w.call('set_layout', {
      changeset: first,
      collection: 'pages',
      revision: 0,
      default: null,
      field: 'layout',
    })
    await w.live(first)
    const home = await w.published('home', 'hero', '2.x')
    const second = await w.opened()
    await w.landing(second)
    const release = await w.live(second)
    const read = await w.call('get_entry', {
      collection: 'pages',
      contentVersion: '2.x',
      locale: 'en',
      slug: 'home',
    })
    const moved = await w.call('move_entry', {
      id: home,
      version: read.entry?.version ?? 0,
      slug: 'start',
    })
    await w.published('start', 'hero', '1.x')
    const third = await w.opened()
    const deleted = await w.call('delete_content_version', {
      collection: 'pages',
      contentVersion: '2.x',
      redirectTo: '1.x',
      changeset: third,
    })
    await w.live(third)
    const { definition, version } = await w.call('get_structure', {})
    const lean = definition.collections['pages@2']
    if (lean === undefined) throw new Error('no pages@2')
    const { cover: _cover, ...properties } = PAGES.collections.pages.schema.properties
    const dropped = await w.call('update_site', {
      version,
      definition: {
        ...definition,
        collections: {
          ...definition.collections,
          'pages@2': { ...lean, schema: { ...PAGES.collections.pages.schema, properties } },
        },
      },
      confirm: true,
    })
    const { base } = await w.writer().listReleases({})

    const back = await crossed(
      'rollback_release',
      { id: release.id, seen: base },
      w.context(w.person),
    ).catch((error: unknown) => [
      Reflect.get(Object(error), 'code'),
      Reflect.get(Object(error), 'message'),
    ])

    expect([moved.outcome, deleted.outcome, dropped.outcome, back]).toEqual([
      'moved',
      'recorded',
      'updated',
      [
        'conflict',
        `The entry ${home} would go back to a revision whose layout does not hold: The recipe "hero" binds "cover", which is no field of the collection.`,
      ],
    ])
  })
})

describe('a selection that moves entries onto a default the live site holds broken', () => {
  async function selected() {
    const w = await world()
    const first = await w.opened()
    await w.landing(first)
    await w.call('set_recipe', { changeset: first, name: 'covered', revision: 0, nodes: COVERED })
    await w.select(first)
    await w.live(first)
    const home = await w.published('home', 'landing')
    const plain = await w.published('plain', null)
    const { definition, version } = await w.call('get_structure', {})
    const pages = PAGES.collections.pages
    const { cover: _cover, ...properties } = pages.schema.properties
    await w.define(
      {
        ...definition,
        collections: { pages: { ...pages, schema: { ...pages.schema, properties } } },
        layouts: { pages: { revision: 1, default: 'covered', field: 'layout' } },
      },
      version + 1,
    )
    return { w, home, plain }
  }

  it('blocks a ChangeSet that takes the field away, naming an entry that named a recipe that holds', async () => {
    const { w, home } = await selected()
    const changeset = await w.opened()
    const unselected = await w.call('set_layout', {
      changeset,
      collection: 'pages',
      revision: 1,
      default: 'covered',
      field: null,
    })

    const asked = await w.call('request_review', { changeset })

    expect([
      unselected.outcome,
      asked.outcome,
      asked.failedEntry,
      asked.verdict?.errors.map((error) => error.params),
    ]).toEqual(['recorded', 'blocked', home, [{ recipe: 'covered', field: 'cover' }]])
  })

  it('lets a ChangeSet that leaves every entry on the recipe it had be reviewed, warning of the one on the default', async () => {
    const { w, plain } = await selected()
    const changeset = await w.opened()
    await w.call('set_recipe', { changeset, name: 'other', revision: 0, nodes: LANDING })

    const asked = await w.call('request_review', { changeset })

    expect([asked.outcome, asked.layoutWarnings]).toEqual([
      'pending_review',
      [{ entry: plain, collection: 'pages', recipe: 'covered', field: 'cover' }],
    ])
  })
})

describe('the approval of a ChangeSet raced by a structure edit', () => {
  it('answers conflict, and the review waits for a decision still', async () => {
    const w = await world()
    const changeset = await w.opened()
    await w.landing(changeset)
    const asked = await w.call('request_review', { changeset })
    const read = await w.call('get_changeset', { id: changeset })
    const seen = {
      generation: read.changeset?.generation ?? -1,
      hash: read.hash ?? '',
      base: read.base ?? { releaseId: null, activationSeq: -1 },
    }
    const context = w.context(w.person)
    const store = new Proxy(context.store, {
      get(target, property, receiver) {
        if (property !== 'decideChangesetReview') return Reflect.get(target, property, receiver)
        return async (...args: Parameters<typeof target.decideChangesetReview>) => {
          await widen(w, 'kind')
          return target.decideChangesetReview(...args)
        }
      },
    })
    const id = asked.changesetReview?.id ?? ''

    const decided = await crossed('approve_review', { id, seen }, { ...context, store })
    const review = await context.store.findChangesetReview(w.key, id)

    expect([decided.outcome, review?.status]).toEqual(['conflict', 'pending'])
  })
})

describe('a version that readers come to see', () => {
  const hidden = {
    ...VERSIONED_PAGES,
    collections: {
      ...VERSIONED_PAGES.collections,
      'pages@2': {
        ...VERSIONED_PAGES.collections['pages@2'],
        schema: PAGES.collections.pages.schema,
      },
    },
    contentVersions: {
      pages: {
        ...VERSIONED_PAGES.contentVersions.pages,
        versions: {
          ...VERSIONED_PAGES.contentVersions.pages.versions,
          'pages@2': { key: '2.x', order: 2, visibility: 'private' },
        },
      },
    },
  }

  async function brokenWhileHidden() {
    const w = await world(hidden)
    const first = await w.opened()
    await w.landing(first, 0, COVERED)
    await w.select(first, 0, null)
    await w.live(first)
    const home = await w.published('home', 'landing', '2.x')
    const { definition, version } = await w.call('get_structure', {})
    await w.define(
      {
        ...definition,
        collections: {
          ...definition.collections,
          'pages@2': VERSIONED_PAGES.collections['pages@2'],
        },
      },
      version + 1,
    )
    return { w, home }
  }

  it('lets the structure change while it is private', async () => {
    const { w } = await brokenWhileHidden()

    const answer = await w.call('update_content_version', {
      collection: 'pages',
      contentVersion: '2.x',
      label: { en: 'Two' },
    })

    expect(answer).toEqual({ outcome: 'updated', version: 4 })
  })

  it('is refused public while a published entry of it names a recipe it cannot lay out', async () => {
    const { w, home } = await brokenWhileHidden()

    const answer = await w.call('update_content_version', {
      collection: 'pages',
      contentVersion: '2.x',
      visibility: 'public',
    })

    expect(answer).toEqual({
      outcome: 'invalid',
      problems: [
        {
          path: `sites.${w.key}.collections.pages@2`,
          message: `would leave the published entry ${home} naming the recipe "landing", which binds "cover", no field of the collection then`,
          fix: 'Keep the field, or name another recipe in the entry and publish it first.',
        },
      ],
    })
  })
})

describe('an approval after a structure edit', () => {
  it('is blocked when the edit leaves a recipe of the ChangeSet binding a field the collection lost', async () => {
    const w = await world()
    const first = await w.opened()
    await w.landing(first)
    await w.select(first, 0, null)
    await w.live(first)
    const home = await w.published('home', 'landing')
    const changeset = await w.opened()
    await w.landing(changeset, 1, COVERED)
    const asked = await w.call('request_review', { changeset })
    const read = await w.call('get_changeset', { id: changeset })
    const { definition, version } = await w.call('get_structure', {})
    const pages = PAGES.collections.pages
    const { cover: _cover, ...properties } = pages.schema.properties
    const lean = await w.call('update_site', {
      version,
      definition: {
        ...definition,
        collections: { pages: { ...pages, schema: { ...pages.schema, properties } } },
      },
      confirm: true,
    })

    const decided = await w.approver().approveReview({
      id: asked.changesetReview?.id ?? '',
      seen: {
        generation: read.changeset?.generation ?? -1,
        hash: read.hash ?? '',
        base: read.base ?? { releaseId: null, activationSeq: -1 },
      },
    })

    expect([
      asked.outcome,
      lean.outcome,
      decided.outcome,
      decided.failedEntry,
      decided.verdict?.errors.map((one) => one.params),
    ]).toEqual([
      'pending_review',
      'updated',
      'blocked',
      home,
      [{ recipe: 'landing', field: 'cover' }],
    ])
  })
})

describe('a family default over a private version', () => {
  const hidden = {
    ...VERSIONED_PAGES,
    contentVersions: {
      pages: {
        ...VERSIONED_PAGES.contentVersions.pages,
        versions: {
          ...VERSIONED_PAGES.contentVersions.pages.versions,
          'pages@2': { key: '2.x', order: 2, visibility: 'private' },
        },
      },
    },
  }

  it('is set while the version is private, and holds the version back from readers', async () => {
    const w = await world(hidden)
    const first = await w.opened()
    await w.landing(first, 0, COVERED)

    const selected = await w.select(first, 0, 'landing')
    await w.live(first)
    const shown = await w.call('update_content_version', {
      collection: 'pages',
      contentVersion: '2.x',
      visibility: 'public',
    })

    expect([selected.outcome, shown]).toEqual([
      'recorded',
      {
        outcome: 'invalid',
        problems: [
          {
            path: `sites.${w.key}.layouts.pages.default`,
            message:
              'is "landing", which binds "cover", no field of the version "2.x" of the collection',
            fix: 'Bind fields the collection has, or name another recipe.',
          },
        ],
      },
    ])
  })
})

type Structure = z.output<OperationByName<'get_structure'>['output']>['definition']

describe('the version a deleted one sends its pages to', () => {
  async function threeVersions() {
    const w = await world(VERSIONED_PAGES)
    await w.published('guide', null, '2.x')
    await crossed(
      'create_content_version',
      { collection: 'pages', key: '3.x', mode: 'empty' },
      { ...w.context(), receipts: true },
    )
    await w.published('guide', null, '3.x')
    return w
  }
  const hidden = (key: string) => ({
    path: `sites.${key}.contentVersions.pages.versions.pages@2.redirectTo`,
    message: 'sends the pages of "2.x" to "3.x", which is private',
    fix: 'Keep the version it names ready and seen by readers, or delete it too with delete_content_version, which sends these pages on.',
  })

  it('follows on when the version it sends pages to is deleted in turn, toward another', async () => {
    const w = await threeVersions()
    await w.published('guide', null, '1.x')
    await w.call('delete_content_version', {
      collection: 'pages',
      contentVersion: '2.x',
      redirectTo: '3.x',
    })

    const answer = await w.call('delete_content_version', {
      collection: 'pages',
      contentVersion: '3.x',
      redirectTo: '1.x',
    })
    const structure = await w.call('get_structure', {})

    expect([answer, structure]).toMatchObject([
      { outcome: 'updated' },
      {
        definition: {
          contentVersions: {
            pages: { versions: { 'pages@2': { state: 'deleted', redirectTo: '1.x' } } },
          },
        },
      },
    ])
  })

  it.each([
    ['3.x', '1.x'],
    ['/3.x/guide/', '/guide/'],
  ])('stays at %s, where its deletion sent it, when update_site says %s', async (sent, said) => {
    const w = await threeVersions()
    await w.published('guide', null, '1.x')
    await w.call('delete_content_version', {
      collection: 'pages',
      contentVersion: '2.x',
      redirectTo: sent,
    })
    const structure = await w.call('get_structure', {})
    const pages = structure.definition.contentVersions['pages']
    const deleted = pages?.versions['pages@2']
    if (pages === undefined || deleted === undefined) throw new Error('no pages@2')

    const answer = await w.call('update_site', {
      version: structure.version ?? 0,
      definition: {
        ...structure.definition,
        contentVersions: {
          pages: {
            ...pages,
            versions: { ...pages.versions, 'pages@2': { ...deleted, redirectTo: said } },
          },
        },
      },
      confirm: true,
    })

    expect(answer).toEqual({
      outcome: 'invalid',
      problems: [
        {
          path: `sites.${w.key}.contentVersions.pages.versions.pages@2`,
          message:
            'is deleted, and a change of the definition neither brings it back, removes it, changes who could read it nor moves where its pages go',
          fix: 'Send it as get_structure answers it, and leave the version its redirectTo names under the key it has.',
        },
      ],
    })
  })

  async function redirecting(
    w: Awaited<ReturnType<typeof world>>,
    redirectTo: string | undefined,
    state: 'ready' | 'deleted',
  ) {
    const { definition, version } = await w.call('get_structure', {})
    const pages = definition.contentVersions['pages']
    const two = pages?.versions['pages@2']
    if (pages === undefined || two === undefined) throw new Error('no pages@2')
    const { redirectTo: _was, ...rest } = two
    const given = { ...rest, state, ...(redirectTo === undefined ? {} : { redirectTo }) }
    const contentVersions = {
      pages: { ...pages, versions: { ...pages.versions, 'pages@2': given } },
    }
    return { definition: { ...definition, contentVersions }, version, confirm: true }
  }

  it('leaves a ready version that names one free to drop it, and as it was when that one is deleted', async () => {
    const w = await threeVersions()
    await w.published('guide', null, '1.x')
    const set = await w.call('update_site', await redirecting(w, '3.x', 'ready'))
    const deleted = await w.call('delete_content_version', {
      collection: 'pages',
      contentVersion: '3.x',
      redirectTo: '1.x',
    })
    const { definition } = await w.call('get_structure', {})

    const dropped = await w.call('update_site', await redirecting(w, undefined, 'ready'))

    expect([
      set.outcome,
      deleted.outcome,
      definition.contentVersions['pages']?.versions['pages@2']?.redirectTo,
      dropped.outcome,
    ]).toEqual(['updated', 'updated', '3.x', 'updated'])
  })

  it('is not for update_site to make: it neither deletes a version nor adds one deleted', async () => {
    const w = await threeVersions()
    const given = await redirecting(w, '3.x', 'ready')
    const { pages } = given.definition.contentVersions
    const page = given.definition.collections['pages']
    if (page === undefined) throw new Error('no pages')
    const gone = { ...pages.versions['pages@2'], key: '0.x', order: 9, state: 'deleted' as const }

    const deletes = await w.call('update_site', await redirecting(w, '3.x', 'deleted'))
    const adds = await w.call('update_site', {
      ...given,
      definition: {
        ...given.definition,
        collections: {
          ...given.definition.collections,
          'pages@9': page,
        },
        contentVersions: {
          pages: { ...pages, next: 10, versions: { ...pages.versions, 'pages@9': gone } },
        },
      },
    })

    const problem = (name: string) => ({
      outcome: 'invalid',
      problems: [
        {
          path: `sites.${w.key}.contentVersions.pages.versions.${name}`,
          message:
            'is not deleted by a change of the definition, which redirects none of its pages',
          fix: 'Delete it with delete_content_version.',
        },
      ],
    })
    expect([deletes, adds]).toEqual([problem('pages@2'), problem('pages@9')])
  })

  it('stays as it is, under its key, and so does the version it names', async () => {
    const w = await threeVersions()
    const stale = await redirecting(w, undefined, 'ready')
    await w.call('delete_content_version', {
      collection: 'pages',
      contentVersion: '2.x',
      redirectTo: '3.x',
    })
    const held = await redirecting(w, '3.x', 'deleted')
    const { pages } = held.definition.contentVersions
    const versions: Record<string, (typeof pages.versions)['pages@2']> = pages.versions
    const { pages: one, 'pages@2': two, 'pages@3': three } = versions
    if (one === undefined || two === undefined || three === undefined) throw new Error('no version')
    const { 'pages@2': _two, ...collections } = held.definition.collections
    const page = held.definition.collections['pages']
    if (page === undefined) throw new Error('no pages')
    const flat = { pages: { ...page, routes: { en: '/:slug/', es: '/es/:slug/' } } }
    const asked = async (given: typeof versions, definition: Partial<Structure> = {}) => {
      const answer = await w.call('update_site', {
        ...held,
        definition: {
          ...held.definition,
          contentVersions: { pages: { ...pages, versions: given } },
          ...definition,
        },
      })
      return answer.problems ?? answer.outcome
    }

    const restored = await asked({
      pages: one,
      'pages@2': { ...two, state: 'ready' },
      'pages@3': three,
    })
    const renamed = await asked({ pages: one, 'pages@2': { ...two, key: '2.0' }, 'pages@3': three })
    const removed = await asked({ pages: one, 'pages@3': three }, { collections })
    const swapped = await asked({
      pages: { ...one, key: '3.x' },
      'pages@2': two,
      'pages@3': { ...three, key: '1.x' },
    })
    const unversioned = await asked({}, { collections: flat, contentVersions: {} })
    const late = await w.call('update_site', stale)
    const labelled = await asked({
      pages: one,
      'pages@2': { ...two, label: { en: 'Two' } },
      'pages@3': three,
    })

    const problems = [
      {
        path: `sites.${w.key}.contentVersions.pages.versions.pages@2`,
        message:
          'is deleted, and a change of the definition neither brings it back, removes it, changes who could read it nor moves where its pages go',
        fix: 'Send it as get_structure answers it, and leave the version its redirectTo names under the key it has.',
      },
    ]
    expect({ restored, renamed, removed, swapped, unversioned }).toEqual({
      restored: problems,
      renamed: problems,
      removed: problems,
      swapped: problems,
      unversioned: problems,
    })
    expect([late.outcome, labelled]).toEqual(['conflict', 'updated'])
  })

  it('stays seen by readers in a ChangeSet that deletes the other', async () => {
    const w = await threeVersions()
    const changeset = await w.opened()
    await w.call('delete_content_version', {
      collection: 'pages',
      contentVersion: '2.x',
      redirectTo: '3.x',
      changeset,
    })

    const answer = await w.call('update_content_version', {
      collection: 'pages',
      contentVersion: '3.x',
      visibility: 'private',
      changeset,
    })

    expect(answer).toEqual({ outcome: 'invalid', problems: [hidden(w.key)] })
  })

  it('stays seen by readers once the other is deleted', async () => {
    const w = await threeVersions()
    await w.call('delete_content_version', {
      collection: 'pages',
      contentVersion: '2.x',
      redirectTo: '3.x',
    })

    const answer = await w.call('update_content_version', {
      collection: 'pages',
      contentVersion: '3.x',
      visibility: 'private',
    })

    expect(answer).toEqual({ outcome: 'invalid', problems: [hidden(w.key)] })
  })

  it('keeps a ChangeSet that deletes the other from review once it is private', async () => {
    const w = await threeVersions()
    const changeset = await w.opened()
    await w.call('delete_content_version', {
      collection: 'pages',
      contentVersion: '2.x',
      redirectTo: '3.x',
      changeset,
    })
    const made = await w.call('update_content_version', {
      collection: 'pages',
      contentVersion: '3.x',
      visibility: 'private',
    })

    const asked = await w
      .call('request_review', { changeset })
      .catch((error: unknown) =>
        error instanceof HollwareError ? [error.code, error.message] : error,
      )

    expect([made.outcome, asked]).toEqual([
      'updated',
      [
        'conflict',
        `The ChangeSet ${changeset} would leave a site whose definition does not hold: sites.${w.key}.contentVersions.pages.versions.pages@2.redirectTo sends the pages of "2.x" to "3.x", which is private.`,
      ],
    ])
  })
})

describe('a version a copy prepares', () => {
  const refused = (error: unknown) =>
    error instanceof HollwareError ? [error.code, error.message] : error

  async function copying(w: Awaited<ReturnType<typeof world>>) {
    const answer = await crossed(
      'create_content_version',
      { collection: 'pages', key: '3.x', from: '1.x', mode: 'published' },
      { ...w.context(), receipts: true },
    )
    return String(answer.receipt?.id)
  }

  const store = (w: Awaited<ReturnType<typeof world>>) => env.SITES.get(env.SITES.idFromName(w.key))

  it('takes no change of a ChangeSet to it while the copy runs', async () => {
    const w = await world(VERSIONED_PAGES)
    const copy = await copying(w)
    const changeset = await w.opened()
    await w.call('update_content_version', {
      collection: 'pages',
      contentVersion: '3.x',
      changeset,
      label: { en: 'Three' },
    })

    const activated = await w.live(changeset).catch(refused)

    expect(activated).toEqual([
      'conflict',
      `The version "3.x" of "pages" is preparing: the copy of the operation ${copy} fills it, and only the copy changes it, to ready or deleted.`,
    ])
  })

  it('is not brought back preparing by a rollback once its copy stopped and it was deleted', async () => {
    const w = await world(VERSIONED_PAGES)
    const first = await w.opened()
    await w.landing(first)
    const release = await w.live(first)
    await copying(w)
    await runInDurableObject(store(w), (_: SiteStore, state) => {
      state.storage.sql.exec(
        "CREATE TRIGGER no_ending BEFORE UPDATE OF mirror_before ON jobs BEGIN SELECT RAISE(ABORT, 'no room'); END",
      )
    })
    for (let steps = 0, at = Date.parse('2026-12-14T12:00:00.000Z'); steps < 12; steps += 1) {
      await runInDurableObject(store(w), (_: SiteStore, state) =>
        jobStep(state.storage, env.DB, new Date(at + steps * 300_000)),
      )
    }
    const deleted = await w.call('delete_content_version', {
      collection: 'pages',
      contentVersion: '3.x',
      redirectTo: '1.x',
    })
    const { base } = await w.writer().listReleases({})

    const back = await w
      .approver()
      .rollbackRelease({ id: release.id, seen: base })
      .catch((error: unknown) => [...[refused(error)].flat(), Reflect.get(Object(error), 'fix')])

    expect([deleted.outcome, back]).toEqual([
      'updated',
      [
        'conflict',
        'The version "3.x" of "pages" would be preparing again, and no copy would fill it.',
        'Create the version again with create_content_version and another key.',
      ],
    ])
  })
})

describe('a version of the content edited while another collection holds a broken default', () => {
  const legacy = {
    ...VERSIONED_PAGES,
    collections: {
      ...VERSIONED_PAGES.collections,
      posts: {
        ...PAGES.collections.pages,
        routes: { en: '/posts/:slug/', es: '/es/posts/:slug/' },
      },
    },
    layouts: { posts: { revision: 1, default: 'gone', field: null } },
  }

  it('records the edit in a ChangeSet', async () => {
    const w = await world(legacy)
    const changeset = await w.opened()

    const answer = await w.call('update_content_version', {
      collection: 'pages',
      contentVersion: '2.x',
      changeset,
      label: { en: 'Two' },
    })

    expect(answer.outcome).toBe('recorded')
  })

  it('deletes the version', async () => {
    const w = await world(legacy)

    const answer = await w.call('delete_content_version', {
      collection: 'pages',
      contentVersion: '2.x',
      redirectTo: '1.x',
    })

    expect(answer.outcome).toBe('updated')
  })

  it('deletes the version with its pages redirected to a path', async () => {
    const w = await world(legacy)
    await w.published('home', null, '1.x')

    const answer = await w.call('delete_content_version', {
      collection: 'pages',
      contentVersion: '2.x',
      redirectTo: '/home/',
    })

    expect(answer.outcome).toBe('updated')
  })
})

describe('a rollback and a restore raced by a structure edit', () => {
  function racing<Method extends 'rollbackRelease' | 'restoreEdition'>(
    w: Awaited<ReturnType<typeof world>>,
    method: Method,
  ) {
    const context = w.context(w.person)
    const store = new Proxy(context.store, {
      get(target, property, receiver) {
        if (property !== method) return Reflect.get(target, property, receiver)
        return async (...args: unknown[]) => {
          await widen(w, 'kind')
          return Reflect.apply(Reflect.get(target, property, receiver), target, args)
        }
      },
    })
    return { ...context, store }
  }

  it('answers conflict for a rollback, and the entry stays published', async () => {
    const w = await world()
    const first = await w.opened()
    await w.landing(first)
    const release = await w.live(first)
    const home = await w.published('home', null)
    const { base } = await w.writer().listReleases({})

    const back = await crossed(
      'rollback_release',
      { id: release.id, seen: base },
      racing(w, 'rollbackRelease'),
    )
    const read = await w.call('get_entry', { collection: 'pages', locale: 'en', slug: 'home' })

    expect([back.outcome, read.entry?.id, read.entry?.status]).toEqual([
      'conflict',
      home,
      'published',
    ])
  })

  it('answers conflict for a restore, and the entry keeps its revision', async () => {
    const w = await world(VERSIONED_PAGES)
    const first = await w.opened()
    const home = await w.write('home', null, first, '2.x')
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
      markdown: w.page('home', null, '/later/'),
    })
    await w.call('publish', { id, version: updated.entry?.version ?? 0 })

    const restored = await crossed(
      'restore_content_version',
      { collection: 'pages', contentVersion: '2.x', release: release.id },
      racing(w, 'restoreEdition'),
    )
    const after = await w.call('get_entry', {
      collection: 'pages',
      contentVersion: '2.x',
      locale: 'en',
      slug: 'home',
    })

    expect([restored.outcome, after.entry?.frontmatter['ctaUrl']]).toEqual(['conflict', '/later/'])
  })
})

describe('entries the live site already holds broken, more than a warning lists', () => {
  async function brokenMany(count: number) {
    const w = await world()
    const first = await w.opened()
    await w.landing(first, 0, COVERED)
    await w.select(first, 0, null)
    await w.live(first)
    const entries: string[] = []
    for (let n = 0; n < count; n += 1) entries.push(await w.published(`page-${n}`, 'landing'))
    const { definition, version } = await w.call('get_structure', {})
    const pages = PAGES.collections.pages
    const { cover: _cover, ...properties } = pages.schema.properties
    await w.define(
      {
        ...definition,
        collections: { pages: { ...pages, schema: { ...pages.schema, properties } } },
      },
      version + 1,
    )
    const changeset = await w.opened()
    await w.call('set_recipe', { changeset, name: 'plain', revision: 0, nodes: LANDING })
    return { w, entries, changeset }
  }

  it('lists 20 of them and says there are more', async () => {
    const { w, changeset } = await brokenMany(21)

    const asked = await w.call('request_review', { changeset })

    expect([asked.outcome, asked.layoutWarnings?.length, asked.layoutWarningsTruncated]).toEqual([
      'pending_review',
      20,
      true,
    ])
  })

  it('records the warnings of an activation at a time in its audit line', async () => {
    const { w, entries, changeset } = await brokenMany(1)
    const generation = await w.approved(changeset)
    await crossed(
      'activate_changeset',
      { id: changeset, generation, publishAt: '2026-12-15T13:00:00.000Z' },
      w.context(w.person),
    )
    const lines: unknown[] = []
    const audit = {
      statement: () => Promise.reject(new Error('not written as a statement')),
      write: async (_site: unknown, line: unknown) => {
        lines.push(line)
      },
    }

    const ran = await runDueActivations({
      key: w.context().site.key,
      site: async () => w.context().site,
      store: w.store,
      clock: { now: () => new Date('2026-12-15T13:00:01.000Z') },
      mayActivate: async (userId) => userId === w.seeded.userId,
      log: () => undefined,
      audit: () => audit,
    })

    expect([
      ran,
      Reflect.get(Object(Reflect.get(Object(lines[0]), 'detail')), 'layoutWarnings'),
    ]).toEqual([1, [{ entry: entries[0], collection: 'pages', recipe: 'landing', field: 'cover' }]])
  })
})
