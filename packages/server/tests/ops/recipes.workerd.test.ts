import { OPERATIONS, type OperationByName, type OperationName } from '@hollware/core'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'

import { cross } from '../../src/boundary.ts'
import { handlers } from '../../src/ops/index.ts'
import type { OperationContext } from '../../src/ops/types.ts'
import { setUp } from './definition-world.ts'
import { LANDING, PAGES, type RecipeNodes } from './recipe-world.ts'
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

async function world() {
  const base = await setUp(PAGES)
  const call = <Name extends OperationName>(
    name: Name,
    input: z.input<OperationByName<Name>['input']>,
  ) => crossed(name, input, base.context())
  const page = (slug: string, layout: string | null, cta = '/start/') =>
    `---\ntitle: The ${slug}\nctaUrl: ${cta}\n${layout === null ? '' : `layout: ${layout}\n`}---\n\nLead.\n\n## Intro\n\nThe intro.\n`
  const write = async (slug: string, layout: string | null, changeset?: string) => {
    const answer = await call('create_draft', {
      collection: 'pages',
      locale: 'en',
      slug,
      markdown: page(slug, layout),
      ...(changeset === undefined ? {} : { changeset }),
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
  return { ...base, call, write, landing, select }
}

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
