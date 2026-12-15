import {
  layoutAttributes,
  layoutTag,
  layoutTree,
  type EntryLayout,
  type LayoutTreeNode,
} from '@hollware/client'

/** What fills the slots of a layout: HTML the site made, by the slot's name. */
export interface LayoutHtmlOptions {
  readonly slots?: Readonly<Record<string, string>>
}

const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (character) => ESCAPES[character] ?? character)
}

function attributesOf(attributes: Readonly<Record<string, string | number | undefined>>): string {
  return Object.entries(attributes)
    .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
    .map(([name, value]) => ` ${name}="${escape(String(value))}"`)
    .join('')
}

/**
 * The HTML of the layout of an entry read with `layout: true` and `formats: ['html']`, for
 * `<Fragment set:html>`: its recipe's nodes as elements with `data-hw` and `data-hw-*` attributes
 * that the site's CSS styles, each slot as the HTML Hollware made safe, and a slot the site fills
 * as `slots[name]`. Every text and attribute is escaped.
 */
export function layoutHtml(
  layout: EntryLayout | null | undefined,
  options: LayoutHtmlOptions = {},
): string {
  if (!layout) return ''
  const inner = layoutTree(layout)
    .map((node) => nodeHtml(node, options.slots ?? {}))
    .join('')
  return `<div${attributesOf({ 'data-hw-layout': layout.recipe })}>${inner}</div>`
}

function nodeHtml(node: LayoutTreeNode, slots: Readonly<Record<string, string>>): string {
  const tag = layoutTag(node)
  const data = layoutAttributes(node)
  if (node.kind === 'image') {
    if (!node.image) return ''
    return `<img${attributesOf({
      ...data,
      src: node.image.src,
      alt: node.image.alt,
      width: node.image.width ?? undefined,
      height: node.image.height ?? undefined,
      srcset: node.image.srcset ?? undefined,
      loading: 'lazy',
    })}>`
  }
  if (node.kind === 'slot') {
    const slot = node.slot
    const html = slot?.html ?? (slot?.name ? slots[slot.name] : undefined) ?? ''
    return `<${tag}${attributesOf(data)}>${html}</${tag}>`
  }
  const link =
    node.href === undefined
      ? {}
      : { href: node.href, rel: node.external ? 'noopener noreferrer' : undefined }
  const text = node.text === undefined ? '' : escape(node.text)
  const children = node.children.map((child) => nodeHtml(child, slots)).join('')
  return `<${tag}${attributesOf({ ...data, ...link })}>${text}${children}</${tag}>`
}
