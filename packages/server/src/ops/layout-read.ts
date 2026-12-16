import {
  boundFields,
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
  readonly written: Readonly<Record<string, unknown>>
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

export interface ReadLayout {
  readonly layout: EntryLayout | null
  readonly fallback: { readonly asked: string; readonly used: string | null } | null
}

export async function readLayout(context: OperationContext, read: LayoutRead): Promise<ReadLayout> {
  const { site } = context
  const layout = layoutOf(site.layouts, read.collection.name, read.collection.edition?.family)
  const name = layoutRecipeName(layout, read.written)
  if (name === null) return { layout: null, fallback: null }
  const chosen =
    [name, layout?.default ?? null]
      .flatMap((one) =>
        one === null ? [] : [{ name: one, parsed: storedRecipe.safeParse(site.recipes[one]) }],
      )
      .flatMap(({ name: one, parsed }) =>
        parsed.success ? [{ name: one, recipe: parsed.data }] : [],
      )
      .find(({ recipe }) =>
        boundFields(recipe).every((field) => Object.hasOwn(read.collection.fields, field)),
      ) ?? null
  const fallback = chosen?.name === name ? null : { asked: name, used: chosen?.name ?? null }
  if (chosen === null) return { layout: null, fallback }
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
  return { layout: { ...resolved, nodes, tags: [SITE_TAG] }, fallback }
}
