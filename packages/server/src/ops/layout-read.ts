import {
  layoutOf,
  layoutRecipeName,
  resolveLayout,
  SITE_TAG,
  storedRecipe,
  type EntryDocument,
  type EntryLayout,
  type LayoutImage,
  type LayoutNode,
  type ResolvedCollection,
} from '@hollware/core'
import type { RevisionUnits } from '../ports.ts'
import type { OperationContext } from './types.ts'

export interface LayoutRead {
  readonly collection: ResolvedCollection
  readonly revision: string
  readonly locale: string
  readonly frontmatter: Readonly<Record<string, unknown>>
  readonly images: Readonly<Record<string, Omit<LayoutImage, 'src'>>> | undefined
  readonly document: EntryDocument
  readonly units: RevisionUnits | null
  readonly html: ((document: EntryDocument) => Promise<string>) | null
}

async function withHtml(
  nodes: readonly LayoutNode[],
  document: EntryDocument,
  render: (document: EntryDocument) => Promise<string>,
): Promise<LayoutNode[]> {
  return Promise.all(
    nodes.map(async (node) => {
      const range = node.slot?.nodes ?? null
      if (node.slot === undefined || range === null) return node
      const html = await render({ ...document, nodes: document.nodes.slice(range[0], range[1]) })
      return { ...node, slot: { ...node.slot, html } }
    }),
  )
}

export async function readLayout(
  context: OperationContext,
  read: LayoutRead,
): Promise<EntryLayout | null> {
  const { site } = context
  const layout = layoutOf(site.layouts, read.collection.name, read.collection.edition?.family)
  const name = layoutRecipeName(layout, read.frontmatter)
  if (name === null) return null
  const parsed = storedRecipe.safeParse(site.recipes[name])
  const fallback = layout?.default ?? null
  const chosen = parsed.success
    ? { name, recipe: parsed.data }
    : fallback === null || fallback === name
      ? null
      : (() => {
          const other = storedRecipe.safeParse(site.recipes[fallback])
          return other.success ? { name: fallback, recipe: other.data } : null
        })()
  if (chosen === null) return null
  const units =
    read.units ??
    (chosen.recipe.nodes.some((node) => node.bind !== undefined && 'section' in node.bind)
      ? await context.store.unitsOf(site.key, read.revision)
      : null)
  const resolved = resolveLayout({
    name: chosen.name,
    recipe: chosen.recipe,
    locale: read.locale,
    defaultLocale: site.defaultLocale,
    frontmatter: read.frontmatter,
    ...(read.images === undefined ? {} : { images: read.images }),
    nodes: read.document.nodes.length,
    sections: units?.sections ?? [],
  })
  const nodes =
    read.html === null ? resolved.nodes : await withHtml(resolved.nodes, read.document, read.html)
  return { ...resolved, nodes, tags: [SITE_TAG] }
}
