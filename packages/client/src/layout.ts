import type { EntryLayout, LayoutNode } from '@hollware/core'

/** A node of a layout with the nodes below it: what a renderer walks. */
export interface LayoutTreeNode extends LayoutNode {
  readonly children: readonly LayoutTreeNode[]
}

/** The nodes of a layout, nested by their depth. */
export function layoutTree(layout: Pick<EntryLayout, 'nodes'>): LayoutTreeNode[] {
  const roots: LayoutTreeNode[] = []
  const open: { readonly depth: number; readonly children: LayoutTreeNode[] }[] = []
  for (const node of layout.nodes) {
    while (open.length > 0 && (open.at(-1)?.depth ?? -1) >= node.depth) open.pop()
    const children: LayoutTreeNode[] = []
    const made: LayoutTreeNode = { ...node, children }
    ;(open.at(-1)?.children ?? roots).push(made)
    open.push({ depth: node.depth, children })
  }
  return roots
}

const TOKEN = /^[a-z0-9:-]{1,16}$/

/**
 * The attributes of a node of a layout: `data-hw` its kind and `data-hw-<prop>` each token, which a
 * site maps to its own CSS. A token that is not a short lowercase word is left out.
 */
export function layoutAttributes(node: Pick<LayoutNode, 'kind' | 'props'>): Record<string, string> {
  const attributes: Record<string, string> = { 'data-hw': node.kind }
  for (const [name, value] of Object.entries(node.props)) {
    const text = String(value)
    if (/^[a-z]{1,16}$/.test(name) && TOKEN.test(text)) attributes[`data-hw-${name}`] = text
  }
  return attributes
}

/** The tag a node of a layout renders as, by its kind: a heading by its level, from h1 to h4. */
export function layoutTag(node: Pick<LayoutNode, 'kind' | 'props'>): string {
  switch (node.kind) {
    case 'heading': {
      const level = Number(node.props['level'] ?? 2)
      return `h${Number.isInteger(level) && level >= 1 && level <= 4 ? level : 2}`
    }
    case 'text':
      return 'p'
    case 'link':
    case 'button':
      return 'a'
    case 'image':
      return 'img'
    case 'grid':
    case 'stack':
    case 'spacer':
    case 'slot':
      return 'div'
  }
}
