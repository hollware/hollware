import {
  layoutOf,
  layoutRecipeName,
  type ResolvedCollection,
  type ResolvedSite,
} from '@hollware/core'
import type { DefinitionBasis } from '../ports.ts'

function basisAt(root: string, name: string, value: unknown): DefinitionBasis {
  return { path: [root, name], value: value === undefined ? null : JSON.stringify(value) }
}

export function layoutBasis(
  site: ResolvedSite,
  collection: ResolvedCollection,
  frontmatter: Readonly<Record<string, unknown>>,
): DefinitionBasis[] {
  const family = collection.edition?.family
  const owners =
    family === undefined || family === collection.name
      ? [collection.name]
      : [collection.name, family]
  const layouts = owners.map((owner) => basisAt('layouts', owner, site.layouts[owner]))
  const name = layoutRecipeName(layoutOf(site.layouts, collection.name, family), frontmatter)
  return name === null ? layouts : [...layouts, basisAt('recipes', name, site.recipes[name])]
}
