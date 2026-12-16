import {
  MarkdownDocument,
  type MarkdownDocumentProps,
} from '@comark/react/components/MarkdownDocument'
import type { EntryBlock } from '@hollware/client'
import type { ReactElement } from 'react'
import { useBlockIds } from './blocks.ts'

/** What `<HollwareContent>` renders: an entry as `getEntry` gives it. */
export interface HollwareContentProps {
  /** The entry, with its `document`: nothing renders without one. */
  readonly entry: { readonly document?: unknown } | null | undefined
  /**
   * Maps the names of the components in the entry (`::callout` is `Callout`) to the site's own
   * React components. An element with no mapping renders as the plain tag.
   */
  readonly components?: NonNullable<MarkdownDocumentProps['components']>
  /** A class for the wrapper `div`, next to Comark's own `comark-content`. */
  readonly className?: string
  /** `answer.blocks` of `getEntry(..., { blocks: true })`, which `blockIds` renders. */
  readonly blocks?: readonly EntryBlock[] | null
  /**
   * Renders each block of `blocks` with `data-hw-block`, its id, through the component Comark
   * would render it with: a plain tag renders it, a component of the site receives it as a prop.
   * Without it the entry renders as if it had no blocks.
   */
  readonly blockIds?: boolean
}

type Value = NonNullable<MarkdownDocumentProps['value']>

function isDocument(value: unknown): value is Value {
  return typeof value === 'object' && value !== null && Array.isArray(Reflect.get(value, 'nodes'))
}

/**
 * The body of an entry: the Comark document Hollware stored when it was written, rendered with
 * `@comark/react`. It is a plain component, so it renders on the server and hydrates in the
 * browser from the same document. Pass `components` to render Hollware's components as your own.
 */
export function HollwareContent({
  entry,
  components,
  className,
  blocks,
  blockIds = false,
}: HollwareContentProps): ReactElement | null {
  const document = entry?.document
  const ids = useBlockIds(document, blocks, components, blockIds)
  if (!isDocument(document)) return null
  return (
    <MarkdownDocument
      value={document}
      components={ids.components}
      transformNode={ids.transformNode}
      className={className}
    />
  )
}
