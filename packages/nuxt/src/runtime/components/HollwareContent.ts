import { MarkdownDocument } from '@comark/vue'
import type { EntryBlock } from '@hollware/client'
import { defineComponent, h, type PropType } from 'vue'
import { useBlockIds } from '../blocks.ts'

export default defineComponent({
  name: 'HollwareContent',
  props: {
    entry: {
      type: Object as PropType<{ document?: unknown } | null | undefined>,
      default: null,
    },
    components: { type: Object as PropType<Record<string, unknown>>, default: () => ({}) },
    blocks: { type: Array as PropType<readonly EntryBlock[] | null | undefined>, default: null },
    blockIds: { type: Boolean, default: false },
  },
  setup(props) {
    const ids = useBlockIds(() => ({
      document: props.entry?.document,
      blocks: props.blocks,
      components: props.components,
      blockIds: props.blockIds,
    }))
    return () => {
      const document = props.entry?.document
      if (typeof document !== 'object' || document === null || !('nodes' in document)) return null
      return h(MarkdownDocument, {
        value: document as never,
        components: ids.value.components,
        transformNode: ids.value.transformNode,
      })
    }
  },
})
