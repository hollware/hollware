import { blockIdMarker, type EntryBlock } from '@hollware/client'
import { computed, toRaw, type ComputedRef } from 'vue'

export interface BlockIdOptions {
  readonly document: unknown
  readonly blocks: readonly EntryBlock[] | null | undefined
  readonly components: Record<string, unknown>
  readonly blockIds: boolean
}

export interface BlockIds {
  readonly components: Record<string, unknown>
  readonly transformNode: NonNullable<ReturnType<typeof blockIdMarker>> | undefined
}

export function useBlockIds(options: () => BlockIdOptions): ComputedRef<BlockIds> {
  return computed(() => {
    const { document, blocks, components, blockIds } = options()
    const transformNode = (blockIds && blockIdMarker(toRaw(document), blocks)) || undefined
    return { components, transformNode }
  })
}
