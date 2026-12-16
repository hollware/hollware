import { MarkdownDocument } from '@comark/vue'
import {
  layoutAttributes,
  layoutTag,
  layoutTree,
  type EntryBlock,
  type EntryLayout,
  type LayoutTreeNode,
} from '@hollware/client'
import {
  defineComponent,
  h,
  toRaw,
  type PropType,
  type Slots,
  type VNodeArrayChildren,
  type VNodeChild,
} from 'vue'
import { useBlockIds, type BlockIds } from '../blocks.ts'

function documentNodes(document: unknown): readonly unknown[] | null {
  if (typeof document !== 'object' || document === null) return null
  const nodes: unknown = Reflect.get(document, 'nodes')
  return Array.isArray(nodes) ? nodes : null
}

export default defineComponent({
  name: 'HollwareLayout',
  props: {
    entry: {
      type: Object as PropType<{ readonly document?: unknown } | null | undefined>,
      default: null,
    },
    layout: { type: Object as PropType<EntryLayout | null | undefined>, default: null },
    components: { type: Object as PropType<Record<string, unknown>>, default: () => ({}) },
    blocks: { type: Array as PropType<readonly EntryBlock[] | null | undefined>, default: null },
    blockIds: { type: Boolean, default: false },
  },
  setup(props, { slots }) {
    const ids = useBlockIds(() => ({
      document: props.entry?.document,
      blocks: props.blocks,
      components: props.components,
      blockIds: props.blockIds,
    }))
    return () => {
      const layout = props.layout
      if (!layout) return null
      const document = toRaw(props.entry?.document)
      return h(
        'div',
        { 'data-hw-layout': layout.recipe },
        layoutTree(layout).map((node) => renderNode(node, document, ids.value, slots)),
      )
    }
  },
})

function renderNode(
  node: LayoutTreeNode,
  document: unknown,
  ids: BlockIds,
  slots: Slots,
): VNodeChild {
  const attributes: Record<string, unknown> = { key: node.id, ...layoutAttributes(node) }
  const tag = layoutTag(node)
  if (node.kind === 'image') {
    if (!node.image) return null
    return h('img', {
      ...attributes,
      src: node.image.src,
      alt: node.image.alt,
      width: node.image.width ?? undefined,
      height: node.image.height ?? undefined,
      srcset: node.image.srcset ?? undefined,
      loading: 'lazy',
    })
  }
  if (node.kind === 'slot') return h(tag, attributes, renderSlot(node, document, ids, slots))
  if (node.href !== undefined) {
    attributes['href'] = node.href
    if (node.external) attributes['rel'] = 'noopener noreferrer'
  }
  const children = node.children.map((child) => renderNode(child, document, ids, slots))
  return h(tag, attributes, node.text === undefined ? children : [node.text, ...children])
}

function renderSlot(
  node: LayoutTreeNode,
  document: unknown,
  ids: BlockIds,
  slots: Slots,
): VNodeArrayChildren {
  const slot = node.slot
  if (!slot) return []
  const range = slot.nodes
  const nodes = documentNodes(document)
  if (range && nodes) {
    const value = { ...(document as object), nodes: nodes.slice(range[0], range[1]) }
    return [
      h(MarkdownDocument, {
        value: value as never,
        components: ids.components,
        transformNode: ids.transformNode,
      }),
    ]
  }
  return slot.name ? (slots[slot.name]?.({ node }) ?? []) : []
}
