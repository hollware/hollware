import { recipeName } from '@hollware/core'
import type { Api, Input, Output } from './api.ts'

export type StoredRecipe = NonNullable<Output<'get_recipe'>['recipe']>
type RecipeNode = Input<'set_recipe'>['nodes'][number]

export interface CollectionLayout {
  readonly revision: number
  readonly default: string | null
  readonly field: string | null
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
  recipe: StoredRecipe | null,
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
  recipe: StoredRecipe,
): Promise<Output<'delete_recipe'>> {
  return api.call('delete_recipe', { changeset, name, revision: recipe.revision })
}

export function saveLayout(
  api: Api,
  changeset: string,
  collection: string,
  layout: CollectionLayout | undefined,
  chosen: { readonly default: string | null; readonly field: string | null },
): Promise<Output<'set_layout'>> {
  return api.call('set_layout', {
    changeset,
    collection,
    revision: layout?.revision ?? 0,
    default: chosen.default,
    field: chosen.field === null || chosen.field.trim() === '' ? null : chosen.field.trim(),
  })
}

export function validRecipeName(name: string): boolean {
  return recipeName.safeParse(name).success
}
