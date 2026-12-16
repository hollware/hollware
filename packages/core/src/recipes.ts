import * as z from 'zod'
import { NAME } from './config/constants.ts'
import { assetIdIn } from './media/index.ts'
import {
  isSafeHref,
  RECIPE_LIMITS,
  type RecipeNodeKind,
  storedLayout,
  type StoredLayout,
  type StoredRecipe,
} from './recipes/stored.ts'
import type { Violation } from './contracts/types.ts'

export const recipeName = z
  .string()
  .regex(NAME)
  .describe('The name of a recipe, such as landing: lowercase letters, digits and hyphens.')

/** The image a node of a layout shows. */
export interface LayoutImage {
  readonly src: string
  readonly alt: string
  readonly width?: number | null
  readonly height?: number | null
  readonly srcset?: string | null
}

/** Where a slot of a layout takes its content: nodes `[start, end)` of `entry.document`. */
export interface LayoutSlot {
  readonly name: string | null
  /** The id of the section it shows, or `null` for the whole body or a slot the site fills. */
  readonly section: string | null
  /** The nodes of `entry.document.nodes` it shows, from `start` up to `end`; `null` when the site fills it. */
  readonly nodes: [number, number] | null
  /** With `formats: ['html']`: those nodes as HTML, which Hollware made safe. */
  readonly html?: string
}

/** A node of a layout, in order, with its depth: a renderer nests them. */
export interface LayoutNode {
  readonly id: string
  readonly depth: number
  readonly kind: RecipeNodeKind
  /** Its tokens: a renderer emits them as `data-hw-*` attributes, never as CSS. */
  readonly props: Record<string, string | number>
  /** For a heading or a text: its text, as plain text. */
  readonly text?: string
  /** For a link or a button: where it leads, a path of the site or an http, https or mailto URL. */
  readonly href?: string
  readonly external?: boolean
  readonly image?: LayoutImage
  readonly slot?: LayoutSlot
}

/** Why a node of a layout was left out, with what it held. */
export type LayoutUnresolvedReason =
  | 'missing'
  | 'type'
  | 'unsafe'
  | 'long'
  | 'section'
  | 'ambiguous'

/** The layout of an entry: its recipe, resolved for the entry and its locale. */
export interface EntryLayout {
  readonly recipe: string
  readonly revision: number
  readonly nodes: LayoutNode[]
  /** The nodes left out with their subtree, and why. */
  readonly unresolved: { readonly node: string; readonly reason: LayoutUnresolvedReason }[]
  /** The cache tags of the layout: a change of a recipe purges `site`. */
  readonly tags: string[]
}

/** The most characters of a field a heading or a text shows. */
export const LAYOUT_TEXT_LIMIT = 2000

export interface LayoutSection {
  readonly id: string
  readonly heading: string | null
  readonly nodeStart: number
  readonly nodeEnd: number
}

export interface LayoutInput {
  readonly name: string
  readonly recipe: StoredRecipe
  readonly locale: string
  readonly defaultLocale: string
  readonly frontmatter: Readonly<Record<string, unknown>>
  readonly images?: Readonly<Record<string, Omit<LayoutImage, 'src'>>>
  readonly nodes: number
  readonly sections: readonly LayoutSection[]
}

type Resolved =
  | { readonly value: Partial<LayoutNode> }
  | { readonly reason: LayoutUnresolvedReason }

function textOf(value: unknown): Resolved {
  if (value === undefined || value === null || value === '') return { reason: 'missing' }
  if (typeof value === 'number' && Number.isFinite(value)) return { value: { text: String(value) } }
  if (typeof value !== 'string') return { reason: 'type' }
  if (value.length > LAYOUT_TEXT_LIMIT) return { reason: 'long' }
  return { value: { text: value } }
}

function hrefOf(value: unknown): Resolved {
  if (value === undefined || value === null || value === '') return { reason: 'missing' }
  if (typeof value !== 'string') return { reason: 'type' }
  if (!isSafeHref(value)) return { reason: 'unsafe' }
  return { value: { href: value, external: /^(https?|mailto):/i.test(value) } }
}

function isImageSource(value: string): boolean {
  if (value.length > RECIPE_LIMITS.url || /\s/.test(value)) return false
  if (value.startsWith('/')) return !value.startsWith('//') && !value.startsWith('/\\')
  if (assetIdIn(value) !== null) return true
  return URL.canParse(value) && ['http:', 'https:'].includes(new URL(value).protocol)
}

function imageOf(value: unknown, input: LayoutInput): Resolved {
  if (value === undefined || value === null || value === '') return { reason: 'missing' }
  const src = typeof value === 'string' ? value : Reflect.get(Object(value), 'src')
  if (typeof src !== 'string') return { reason: 'type' }
  if (!isImageSource(src)) return { reason: 'unsafe' }
  const own = typeof value === 'object' ? Reflect.get(Object(value), 'alt') : undefined
  const known = input.images?.[src]
  const alt = typeof own === 'string' ? own : (known?.alt ?? '')
  return { value: { image: { ...known, src, alt: alt.slice(0, LAYOUT_TEXT_LIMIT) } } }
}

function slotOf(
  name: string | null,
  bind: StoredRecipe['nodes'][number]['bind'],
  input: LayoutInput,
): Resolved {
  if (bind === undefined) return { value: { slot: { name, section: null, nodes: null } } }
  if ('body' in bind) return { value: { slot: { name, section: null, nodes: [0, input.nodes] } } }
  if (!('section' in bind)) return { reason: 'type' }
  const found = input.sections.filter((section) => section.heading === bind.section)
  const [section, other] = found
  if (section === undefined) return { reason: 'section' }
  if (other !== undefined) return { reason: 'ambiguous' }
  return {
    value: { slot: { name, section: section.id, nodes: [section.nodeStart, section.nodeEnd] } },
  }
}

function resolveNode(node: StoredRecipe['nodes'][number], input: LayoutInput): Resolved {
  const { bind } = node
  if (node.kind === 'slot') {
    const name = Reflect.get(node.props, 'name')
    return slotOf(typeof name === 'string' ? name : null, bind, input)
  }
  if (bind === undefined) return { value: {} }
  if ('text' in bind) {
    const text = bind.text[input.locale] ?? bind.text[input.defaultLocale]
    return text === undefined ? { reason: 'missing' } : { value: { text } }
  }
  if ('url' in bind) return hrefOf(bind.url)
  if (!('field' in bind)) return { reason: 'type' }
  const value = input.frontmatter[bind.field]
  if (node.kind === 'image') return imageOf(value, input)
  if (node.kind === 'link' || node.kind === 'button') return hrefOf(value)
  return textOf(value)
}

function tokens(props: Readonly<Record<string, unknown>>): Record<string, string | number> {
  return Object.fromEntries(
    Object.entries(props).filter(
      (entry): entry is [string, string | number] =>
        typeof entry[1] === 'string' || typeof entry[1] === 'number',
    ),
  )
}

/**
 * The layout of an entry: each node of the recipe with what it binds, in order. A node whose
 * bind finds nothing it may show is left out with its subtree, and listed in `unresolved`.
 */
export function resolveLayout(input: LayoutInput): Omit<EntryLayout, 'tags'> {
  const nodes: LayoutNode[] = []
  const unresolved: { node: string; reason: LayoutUnresolvedReason }[] = []
  let skipBelow: number | null = null
  for (const node of input.recipe.nodes) {
    if (skipBelow !== null && node.depth > skipBelow) continue
    skipBelow = null
    const resolved = resolveNode(node, input)
    if ('reason' in resolved) {
      unresolved.push({ node: node.id, reason: resolved.reason })
      skipBelow = node.depth
      continue
    }
    const { kind, id, depth } = node
    nodes.push({ ...resolved.value, id, depth, kind, props: tokens(node.props) })
  }
  return { recipe: input.name, revision: input.recipe.revision, nodes, unresolved }
}

/** The recipe an entry of a collection is laid out with: the one its field names, else the default. */
export function layoutRecipeName(
  layout: StoredLayout | null,
  frontmatter: Readonly<Record<string, unknown>>,
): string | null {
  if (layout === null) return null
  const chosen = layout.field === null ? undefined : frontmatter[layout.field]
  return typeof chosen === 'string' && chosen !== '' ? chosen : layout.default
}

/** The layout selection of a collection, read from the layouts of a site: its own, else its family's. */
export function layoutOf(
  layouts: Readonly<Record<string, unknown>>,
  collection: string,
  family?: string,
): StoredLayout | null {
  const raw = layouts[collection] ?? (family === undefined ? undefined : layouts[family])
  const parsed = storedLayout.safeParse(raw)
  return parsed.success ? parsed.data : null
}

/** The violation of `layout-exists`: the layout of an entry names a recipe the site lacks. */
export function layoutViolation(recipe: string, field: string | null): Violation {
  return {
    contract: 'layout-exists',
    severity: 'error',
    path: field === null ? '/frontmatter' : `/frontmatter/${field}`,
    message: `The layout names the recipe ${JSON.stringify(recipe)}, which the site does not have.`,
    fix: 'Name a recipe describe_site lists, or set it with set_recipe in the same ChangeSet.',
    params: { recipe },
  }
}
