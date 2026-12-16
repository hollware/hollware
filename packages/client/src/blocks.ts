import type { EntryBlock } from '@hollware/core'

const BLOCK_ATTRIBUTE = 'data-hw-block'

type Element = unknown[]
type Blocks = readonly Pick<EntryBlock, 'id' | 'name' | 'path'>[] | null | undefined

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function elementAt(nodes: readonly unknown[], path: readonly number[]): Element | undefined {
  let node: unknown = nodes
  for (const at of path) {
    if (!Array.isArray(node)) return undefined
    node = node[at]
  }
  return Array.isArray(node) ? node : undefined
}

function nodesOf(document: unknown): readonly unknown[] | undefined {
  if (typeof document !== 'object' || document === null) return undefined
  const nodes: unknown = Reflect.get(document, 'nodes')
  return Array.isArray(nodes) ? nodes : undefined
}

function marked<Document>(
  document: Document,
  blocks: Blocks,
  mark: (attributes: Record<string, unknown>, id: string) => Record<string, unknown>,
): Document {
  const original = nodesOf(document)
  if (!blocks || blocks.length === 0 || original === undefined) return document
  const nodes: Element = [...original]
  for (const block of blocks) {
    if (block.path.length === 0 || elementAt(original, block.path)?.[0] !== block.name) continue
    let node: Element = nodes
    for (const at of block.path) {
      const copy = [...(node[at] as Element)]
      node[at] = copy
      node = copy
    }
    node[1] = mark(isRecord(node[1]) ? node[1] : {}, block.id)
  }
  return { ...document, nodes }
}

/**
 * The document of an entry with each of its blocks marked: the node of a block gets the attribute
 * `data-hw-block`, its id, so a component of the site and the page it renders know which block
 * they show. A block whose node is not where its path leads is left as it is. Without blocks the
 * document is the same object. For a renderer of Comark, use `blockIdMarker`: an attribute added to a node without any would
 * change what `props` the bindings inside it read.
 */
export function withBlockIds<Document>(document: Document, blocks: Blocks): Document {
  return marked(document, blocks, (attributes, id) => ({ ...attributes, [BLOCK_ATTRIBUTE]: id }))
}

/** What Comark gives a `transformNode` for each element node: the node and its resolved props. */
export interface BlockIdContext {
  readonly node: unknown
  readonly props: Record<string, unknown>
}

/**
 * A `transformNode` for Comark that adds `data-hw-block` to the props Comark resolved for the node
 * of each block, found by the node its path leads to, so nothing the document holds makes a node
 * a block or gives it another id. It changes no tag and returns nothing, so Comark resolves,
 * scopes and renders every node as it does without it. Without blocks, or without nodes, it is
 * `null`.
 */
export function blockIdMarker(
  document: unknown,
  blocks: Blocks,
): ((context: BlockIdContext) => undefined) | null {
  const nodes = nodesOf(document)
  if (!blocks || blocks.length === 0 || nodes === undefined) return null
  const byNode = new WeakMap<object, string>()
  for (const { id, name, path } of blocks) {
    const node = elementAt(nodes, path)
    if (node !== undefined && node[0] === name && !byNode.has(node)) byNode.set(node, id)
  }
  return ({ node, props }) => {
    const id = typeof node === 'object' && node !== null ? byNode.get(node) : undefined
    if (id !== undefined) Reflect.set(props, BLOCK_ATTRIBUTE, id)
    return undefined
  }
}
