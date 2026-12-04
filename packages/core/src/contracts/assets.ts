import { assetIdIn, assetIdsIn } from '../media/index.ts'
import type { ProcessedMarkdown } from '../markdown/types.ts'
import { pointer } from './text.ts'
import type { Violation } from './types.ts'

/** The `asset:` references of a file, each once, where it names them: a frontmatter field or the body. */
export function assetReferencesOf(markdown: ProcessedMarkdown): readonly AssetReference[] {
  const lines = new Map<string, number>()
  for (const { src: url, line } of [
    ...markdown.extracted.images.map(({ src, line }) => ({ src, line })),
    ...markdown.extracted.links.map(({ href, line }) => ({ src: href, line })),
  ]) {
    const id = assetIdIn(url)
    if (id !== null && line !== undefined && !lines.has(id)) lines.set(id, line)
  }
  const seen = new Set<string>()
  const references: AssetReference[] = []
  const add = (id: string, path: string, line?: number) => {
    if (seen.has(id)) return
    seen.add(id)
    references.push(line === undefined ? { id, path } : { id, path, line })
  }
  for (const [field, value] of Object.entries(markdown.frontmatter)) {
    for (const id of assetIdsIn(value)) add(id, `/frontmatter${pointer([field])}`)
  }
  for (const id of assetIdsIn(markdown.document)) add(id, '/body', lines.get(id))
  return references
}

export interface AssetReference {
  readonly id: string
  readonly path: string
  readonly line?: number
}

/** A reference to an asset the site does not have. */
export function missingAssetViolation(reference: AssetReference): Violation {
  return {
    contract: 'asset-exists',
    severity: 'error',
    path: reference.path,
    message: `The site has no asset ${reference.id}.`,
    fix: 'Use the asset:ast_… reference that upload_asset or list_assets answered, or upload the file with upload_asset first.',
    params: { asset: reference.id },
    ...(reference.line === undefined ? {} : { line: reference.line }),
  }
}
