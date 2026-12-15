import { MarkdownDocument } from '@comark/vue'
import {
  layoutAttributes,
  layoutTag,
  layoutTree,
  type EntryLayout,
  type LayoutTreeNode,
} from '@hollware/client'
import {
  defineComponent,
  h,
  type PropType,
  type Slots,
  type VNodeArrayChildren,
  type VNodeChild,
} from 'vue'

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
  },
  setup(props, { slots }) {
    return () => {
      const layout = props.layout
      if (!layout) return null
      const document = props.entry?.document
      return h(
        'div',
        { 'data-hw-layout': layout.recipe },
        layoutTree(layout).map((node) => renderNode(node, document, props.components, slots)),
      )
    }
  },
})

function renderNode(
  node: LayoutTreeNode,
  document: unknown,
  components: Record<string, unknown>,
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
  if (node.kind === 'slot') return h(tag, attributes, renderSlot(node, document, components, slots))
  if (node.href !== undefined) {
    attributes['href'] = node.href
    if (node.external) attributes['rel'] = 'noopener noreferrer'
  }
  const children = node.children.map((child) => renderNode(child, document, components, slots))
  return h(tag, attributes, node.text === undefined ? children : [node.text, ...children])
}

function renderSlot(
  node: LayoutTreeNode,
  document: unknown,
  components: Record<string, unknown>,
  slots: Slots,
): VNodeArrayChildren {
  const slot = node.slot
  if (!slot) return []
  const range = slot.nodes
  const nodes = documentNodes(document)
  if (range && nodes) {
    const value = { ...(document as object), nodes: nodes.slice(range[0], range[1]) }
    return [h(MarkdownDocument, { value: value as never, components })]
  }
  return slot.name ? (slots[slot.name]?.({ node }) ?? []) : []
}
