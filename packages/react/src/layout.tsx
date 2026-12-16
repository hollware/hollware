import {
  MarkdownDocument,
  type MarkdownDocumentProps,
} from '@comark/react/components/MarkdownDocument'
import {
  layoutAttributes,
  layoutTag,
  layoutTree,
  type EntryBlock,
  type EntryLayout,
  type LayoutTreeNode,
} from '@hollware/client'
import { createElement, type ReactElement, type ReactNode } from 'react'
import { useBlockIds, type BlockIds } from './blocks.ts'

/** What `<HollwareLayout>` renders: `answer.entry` and `answer.layout` of `getEntry(..., { layout: true })`. */
export interface HollwareLayoutProps {
  readonly entry: { readonly document?: unknown } | null | undefined
  readonly layout: EntryLayout | null | undefined
  /** The site's own components for the components of the entry, as `<HollwareContent>` takes them. */
  readonly components?: NonNullable<MarkdownDocumentProps['components']>
  /** What fills a slot the site fills, by the slot's name. */
  readonly slots?: Readonly<Record<string, ReactNode>>
  /** `answer.blocks` of `getEntry(..., { blocks: true })`, which `blockIds` renders. */
  readonly blocks?: readonly EntryBlock[] | null
  /** Renders each block of `blocks` with `data-hw-block`, its id, as `<HollwareContent>` does. */
  readonly blockIds?: boolean
}

type Value = NonNullable<MarkdownDocumentProps['value']>

interface Rendering {
  readonly document: unknown
  readonly ids: BlockIds<NonNullable<HollwareLayoutProps['components']>>
  readonly slots: Readonly<Record<string, ReactNode>>
}

/**
 * The layout of an entry: its recipe's nodes as plain elements with `data-hw` and `data-hw-*`
 * attributes that the site's CSS styles, and each slot as the part of the entry's document it
 * shows. Text is always text, and a link leads only where Hollware checked.
 */
export function HollwareLayout({
  entry,
  layout,
  components,
  slots = {},
  blocks,
  blockIds = false,
}: HollwareLayoutProps): ReactElement | null {
  const ids = useBlockIds(entry?.document, blocks, components, blockIds)
  if (!layout) return null
  const rendering = { document: entry?.document, ids, slots }
  return (
    <div data-hw-layout={layout.recipe}>
      {layoutTree(layout).map((node) => renderNode(node, rendering))}
    </div>
  )
}

function renderNode(node: LayoutTreeNode, rendering: Rendering): ReactNode {
  const data = layoutAttributes(node)
  if (node.kind === 'image') {
    if (!node.image) return null
    return (
      <img
        {...data}
        key={node.id}
        src={node.image.src}
        alt={node.image.alt}
        width={node.image.width ?? undefined}
        height={node.image.height ?? undefined}
        srcSet={node.image.srcset ?? undefined}
        loading="lazy"
      />
    )
  }
  const attributes: Record<string, unknown> = { key: node.id, ...data }
  if (node.kind === 'slot') {
    return createElement(layoutTag(node), attributes, renderSlot(node, rendering))
  }
  if (node.href !== undefined) {
    attributes['href'] = node.href
    if (node.external) attributes['rel'] = 'noopener noreferrer'
  }
  return createElement(
    layoutTag(node),
    attributes,
    node.text,
    ...node.children.map((child) => renderNode(child, rendering)),
  )
}

function renderSlot(node: LayoutTreeNode, rendering: Rendering): ReactNode {
  const slot = node.slot
  if (!slot) return null
  const nodes: unknown =
    typeof rendering.document === 'object' && rendering.document !== null
      ? Reflect.get(rendering.document, 'nodes')
      : null
  if (slot.nodes && Array.isArray(nodes)) {
    const value = {
      ...(rendering.document as object),
      nodes: nodes.slice(slot.nodes[0], slot.nodes[1]),
    } as Value
    return (
      <MarkdownDocument
        value={value}
        components={rendering.ids.components}
        transformNode={rendering.ids.transformNode}
      />
    )
  }
  return slot.name ? (rendering.slots[slot.name] ?? null) : null
}
