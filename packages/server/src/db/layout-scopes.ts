import { LAYOUT_SCOPE_BYTES } from '../limits.ts'
import type { LayoutScope } from '../ports.ts'

function chosen(frontmatter: string, field: string, fallback: string): string {
  const path = `'$."' || ${field} || '"'`
  return `CASE WHEN json_type(${frontmatter}, ${path}) = 'text' AND json_extract(${frontmatter}, ${path}) <> '' THEN json_extract(${frontmatter}, ${path}) ELSE ${fallback} END`
}

export const SCOPES = '@scopes'

export function scopeMatch(frontmatter: string, collection: string, held: boolean): string {
  const after = chosen(
    frontmatter,
    `json_extract(s.value, '$.field')`,
    `json_extract(s.value, '$.default')`,
  )
  const before = `CASE WHEN json_type(s.value, '$.was') = 'object' THEN ${chosen(frontmatter, `json_extract(s.value, '$.was.field')`, `json_extract(s.value, '$.was.default')`)} END`
  const broken = `(${after}) IS NOT NULL AND (${after}) NOT IN (SELECT value FROM json_each(s.value, '$.ok'))`
  const whose = held
    ? `(${before}) = (${after}) AND (${after}) NOT IN (SELECT value FROM json_each(s.value, '$.fresh'))`
    : `((${before}) IS NULL OR (${before}) <> (${after}) OR (${after}) IN (SELECT value FROM json_each(s.value, '$.fresh')))`
  return `EXISTS (SELECT 1 FROM json_each(${SCOPES}) AS s WHERE json_extract(s.value, '$.collection') = ${collection} AND ${broken} AND ${whose})`
}

export function scopeChunks(scopes: readonly LayoutScope[]): string[] {
  const chunks: string[] = []
  let part: string[] = []
  let bytes = 2
  for (const scope of scopes) {
    const one = JSON.stringify(scope)
    const size = new TextEncoder().encode(one).length + 1
    if (part.length > 0 && bytes + size > LAYOUT_SCOPE_BYTES) {
      chunks.push(`[${part.join(',')}]`)
      part = []
      bytes = 2
    }
    part.push(one)
    bytes += size
  }
  if (part.length > 0) chunks.push(`[${part.join(',')}]`)
  return chunks
}

export function chosenRecipe(
  frontmatter: Readonly<Record<string, unknown>>,
  layout: { readonly field: string | null; readonly default: string | null },
): string | null {
  const named = layout.field === null ? undefined : frontmatter[layout.field]
  return typeof named === 'string' && named !== '' ? named : layout.default
}
