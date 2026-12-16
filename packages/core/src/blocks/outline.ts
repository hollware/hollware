import { canonicalJson, sha256Hex } from '../contracts/hash.ts'
import type { ComponentUse } from '../markdown/types.ts'
import { blockInstances, type BlockInstance } from './instances.ts'

/** A block of a body with the SHA-256 of its name, props and content, and its text. */
export interface OutlinedBlock extends BlockInstance {
  readonly hash: string
  readonly text: string
}

/** The node a path leads to in the nodes of a document, or `undefined`. */
export function nodeAt(nodes: readonly unknown[], path: readonly number[]): unknown {
  let node: unknown = nodes
  for (const [depth, at] of path.entries()) {
    if (!Array.isArray(node) || (depth > 0 && at < 2)) return undefined
    node = node[at]
  }
  return node
}

/** The text a node holds, its children's included. */
export function textOf(node: unknown, depth = 0): string {
  if (typeof node === 'string') return node
  if (!Array.isArray(node) || depth > 100) return ''
  let text = ''
  for (let at = 2; at < node.length; at++) text += ` ${textOf(node[at], depth + 1)}`
  return text
}

/** The text the matcher compares a block by: the attributes of its node and the text it holds. */
export function blockText(node: unknown): string {
  const attributes = Array.isArray(node) ? node[1] : undefined
  return `${canonicalJson(attributes ?? {})} ${textOf(node)}`
}

/** The blocks of a body, each with its hash and text, in the order they are written. */
export async function outlineBlocks(
  nodes: readonly unknown[],
  components: readonly ComponentUse[],
  isBlock: (name: string) => boolean,
): Promise<OutlinedBlock[]> {
  const instances = blockInstances(nodes, components, isBlock)
  return Promise.all(
    instances.map(async (instance) => {
      const node = nodeAt(nodes, instance.path)
      const children = Array.isArray(node) ? node.slice(2) : []
      return {
        ...instance,
        hash: await sha256Hex(canonicalJson([instance.name, instance.props, children])),
        text: blockText(node),
      }
    }),
  )
}
