import { MARKER_TAG, NATIVE_TAGS, RAW_HTML_PREFIX } from '../markdown/policy.ts'
import type { ComponentUse } from '../markdown/types.ts'

/** A block in the body: where its node sits, the block it is in and the slot of that block. */
export interface BlockInstance {
  readonly name: string
  readonly props: Readonly<Record<string, unknown>>
  readonly line: number | null
  /** The indexes that lead to its node: into the document's nodes, then into each node's children (2 and up). */
  readonly path: readonly number[]
  /** The index in the list of the block it is in, or `null` in the body itself. */
  readonly parent: number | null
  /** The slot of that block, `default` outside any `#slot`; `null` in the body itself. */
  readonly slot: string | null
  /** The slots that hold Markdown besides blocks. */
  readonly markdown: readonly string[]
}

interface Walk {
  readonly components: readonly ComponentUse[]
  readonly isBlock: (name: string) => boolean
  readonly found: BlockInstance[]
  used: number
}

function isBlank(node: unknown): boolean {
  return typeof node === 'string' && node.trim() === ''
}

function slotOf(child: unknown): string | null {
  if (!Array.isArray(child) || child[0] !== 'template') return null
  const name: unknown = Reflect.get(Object(child[1]), 'name')
  return typeof name === 'string' ? name : 'default'
}

function isComponent(tag: unknown): tag is string {
  return (
    typeof tag === 'string' &&
    tag !== MARKER_TAG &&
    !tag.startsWith(RAW_HTML_PREFIX) &&
    !NATIVE_TAGS.has(tag)
  )
}

function visitChildren(
  walk: Walk,
  node: readonly unknown[],
  path: readonly number[],
  parent: number | null,
  slot: string | null,
): void {
  for (let at = 2; at < node.length; at++) {
    const child = node[at]
    if (Array.isArray(child)) visit(walk, child, [...path, at], parent, slot)
  }
}

function visit(
  walk: Walk,
  node: readonly unknown[],
  path: readonly number[],
  parent: number | null,
  slot: string | null,
): void {
  const tag: unknown = node[0]
  if (!isComponent(tag)) {
    visitChildren(walk, node, path, parent, slot)
    return
  }
  const use = walk.components[walk.used]
  walk.used++
  if (!walk.isBlock(tag)) {
    visitChildren(walk, node, path, parent, slot)
    return
  }
  const index = walk.found.length
  const markdown = new Set<string>()
  walk.found.push({
    name: tag,
    props: use?.props ?? {},
    line: use?.line ?? null,
    path,
    parent,
    slot,
    markdown: [],
  })
  for (let at = 2; at < node.length; at++) {
    const child = node[at]
    const named = slotOf(child)
    const inSlot = named ?? 'default'
    const children = named === null ? [child] : (child as unknown[]).slice(2)
    const base = named === null ? path : [...path, at]
    const offset = named === null ? at : 2
    children.forEach((one, position) => {
      if (isBlank(one)) return
      if (!Array.isArray(one) || !isComponent(one[0]) || !walk.isBlock(one[0])) markdown.add(inSlot)
      if (Array.isArray(one)) {
        visit(
          walk,
          one,
          named === null ? [...path, at] : [...base, offset + position],
          index,
          inSlot,
        )
      }
    })
  }
  walk.found[index] = { ...(walk.found[index] as BlockInstance), markdown: [...markdown] }
}

/**
 * The blocks of a body in the order they are written, each with the block it is in. `components`
 * is what the pipeline extracted, in the same order, and gives each its props and line.
 */
export function blockInstances(
  nodes: readonly unknown[],
  components: readonly ComponentUse[],
  isBlock: (name: string) => boolean,
): BlockInstance[] {
  const walk: Walk = { components, isBlock, found: [], used: 0 }
  nodes.forEach((node, at) => {
    if (Array.isArray(node)) visit(walk, node, [at], null, null)
  })
  return walk.found
}
