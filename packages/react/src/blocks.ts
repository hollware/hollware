import { blockIdMarker, type EntryBlock } from '@hollware/client'
import type { NodeTransform } from 'comark'
import { useMemo } from 'react'

export interface BlockIds<Given> {
  readonly components: Given | undefined
  readonly transformNode?: NodeTransform
}

export function useBlockIds<Given>(
  document: unknown,
  blocks: readonly EntryBlock[] | null | undefined,
  components: Given | undefined,
  blockIds: boolean,
): BlockIds<Given> {
  const transformNode = useMemo(
    () => (blockIds && blockIdMarker(document, blocks)) || undefined,
    [document, blocks, blockIds],
  )
  return { components, transformNode }
}
