import { recipeName } from '@hollware/core'
import type { Messages } from '../i18n/en.ts'
import type { Api, Input, Output } from './api.ts'
import type { Held } from './draft.ts'

export type StoredRecipe = NonNullable<Output<'get_recipe'>['recipe']>
type RecipeNode = Input<'set_recipe'>['nodes'][number]

export interface CollectionLayout {
  readonly revision: number
  readonly default: string | null
  readonly field: string | null
  readonly over?: LayoutChoice
  readonly proposed?: number
}

export interface LayoutChoice {
  readonly default: string | null
  readonly field: string
  readonly over?: LayoutChoice
}

export type LayoutRead<Layout> =
  | { readonly state: 'held'; readonly layout: Layout | null }
  | { readonly state: 'reading' | 'unread' }

export function layoutRead<Layout>(
  collection: string,
  live: Readonly<Record<string, Layout | null>> | null,
  changeset: {
    readonly querying: boolean
    readonly failed: boolean
    readonly held: Readonly<Record<string, Layout | null>> | undefined
  } | null,
): LayoutRead<Layout> {
  if (live === null) return { state: 'reading' }
  const published = Object.hasOwn(live, collection) ? (live[collection] ?? null) : null
  if (changeset === null) return { state: 'held', layout: published }
  if (changeset.querying) return { state: 'reading' }
  if (changeset.failed) return { state: 'unread' }
  const { held } = changeset
  if (held === undefined) return { state: 'reading' }
  return {
    state: 'held',
    layout: Object.hasOwn(held, collection) ? (held[collection] ?? null) : published,
  }
}

export function layoutChoice(layout: CollectionLayout | null): LayoutChoice {
  return {
    default: layout?.default ?? null,
    field: layout?.field ?? '',
    ...(layout?.over === undefined ? {} : { over: layout.over }),
  }
}

export function readRecipe(
  api: Api,
  name: string,
  changeset: string | null,
): Promise<Output<'get_recipe'>> {
  return api.call('get_recipe', changeset === null ? { name } : { name, changeset })
}

export function recipeSource(recipe: StoredRecipe | null): string {
  if (recipe === null) return '[]'
  return JSON.stringify(
    recipe.nodes.map(({ id, depth, kind, props, bind }) => ({
      id,
      depth,
      kind,
      ...(Object.keys(props).length === 0 ? {} : { props }),
      ...(bind === undefined ? {} : { bind }),
    })),
    null,
    2,
  )
}

export function recipeNodes(source: string): RecipeNode[] | null {
  try {
    const parsed: unknown = JSON.parse(source)
    return Array.isArray(parsed) && parsed.length > 0 ? (parsed as RecipeNode[]) : null
  } catch {
    return null
  }
}

export function saveRecipe(
  api: Api,
  changeset: string,
  name: string,
  { read: recipe }: Held<StoredRecipe | null>,
  nodes: readonly RecipeNode[],
): Promise<Output<'set_recipe'>> {
  return api.call('set_recipe', {
    changeset,
    name,
    revision: recipe?.revision ?? 0,
    ...(recipe === null ? {} : { label: recipe.label }),
    nodes: [...nodes],
  })
}

export function deleteRecipe(
  api: Api,
  changeset: string,
  name: string,
  { read: recipe }: Held<StoredRecipe | null>,
): Promise<Output<'delete_recipe'>> {
  return api.call('delete_recipe', { changeset, name, revision: recipe?.revision ?? 0 })
}

export function saveLayout(
  api: Api,
  changeset: string,
  collection: string,
  { read: layout }: Held<CollectionLayout | null>,
  chosen: LayoutChoice,
): Promise<Output<'set_layout'>> {
  return api.call('set_layout', {
    changeset,
    collection,
    revision: layout?.revision ?? 0,
    ...(layout?.proposed === undefined ? {} : { proposal: layout.proposed }),
    default: chosen.default,
    field: chosen.field.trim() === '' ? null : chosen.field.trim(),
  })
}

export function validRecipeName(name: string): boolean {
  return recipeName.safeParse(name).success
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

function layoutOf(value: unknown): CollectionLayout | null {
  if (!isRecord(value)) return null
  const { revision, default: recipe, field } = value
  return typeof revision === 'number'
    ? {
        revision,
        default: typeof recipe === 'string' ? recipe : null,
        field: typeof field === 'string' ? field : null,
      }
    : null
}

export async function readLayouts(
  api: Api,
  changeset: string,
  text: Messages,
): Promise<Readonly<Record<string, CollectionLayout | null>>> {
  const read = await api.call('get_changeset', { id: changeset })
  const errors = text.changesets.rebase
  const { hash, changeset: summary } = read
  if (summary === undefined) throw new Error(errors.not_found)
  if (summary.status !== 'open') throw new Error(errors.not_open)
  const { generation } = summary
  if (hash === undefined || generation === undefined) throw new Error(errors.conflict)
  const layouts = await Promise.all(
    (read.layouts ?? []).map(async ({ name, stale }) => {
      const one = await api.call('get_changeset', {
        id: changeset,
        definition: { kind: 'layouts', name, generation, hash },
      })
      if (one.outcome !== 'ok' || !one.changeset) throw new Error(errors.conflict)
      if (one.changeset.status !== 'open') throw new Error(errors.not_open)
      const proposed = layoutOf(one.definition?.value)
      if (!stale) return [name, proposed] as const
      const live = layoutOf(one.definition?.was)
      const layout = {
        revision: live?.revision ?? 0,
        default: proposed?.default ?? null,
        field: proposed?.field ?? null,
        over: layoutChoice(live),
        proposed: proposed?.revision ?? 0,
      }
      return [name, layout] as const
    }),
  )
  return Object.fromEntries(layouts)
}
