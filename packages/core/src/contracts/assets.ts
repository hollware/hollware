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

/** What an alt check needs of an asset the site has: its format and its alts by locale. */
export interface AssetAlts {
  readonly format: string
  readonly alts: Readonly<Record<string, string>>
}

export interface AssetAltCheck {
  readonly markdown: ProcessedMarkdown
  readonly locale: string
  readonly defaultLocale: string
  /** The id of the collection's images-have-alt contract. */
  readonly contract: string
  readonly assets: ReadonlyMap<string, AssetAlts>
}

interface AssetUse {
  readonly id: string
  readonly path: string
  readonly line?: number
}

const hasText = (value: unknown) => typeof value === 'string' && value.trim() !== ''

function frontmatterUses(value: unknown, segments: readonly string[], depth = 0): AssetUse[] {
  if (depth > 200) return []
  if (typeof value === 'string') {
    const id = assetIdIn(value)
    return id === null ? [] : [{ id, path: `/frontmatter${pointer(segments)}` }]
  }
  if (Array.isArray(value)) {
    return value.flatMap((child, index) =>
      frontmatterUses(child, [...segments, String(index)], depth + 1),
    )
  }
  if (typeof value !== 'object' || value === null) return []
  const src: unknown = Reflect.get(value, 'src')
  const id = typeof src === 'string' ? assetIdIn(src) : null
  if (id !== null) {
    return hasText(Reflect.get(value, 'alt'))
      ? []
      : [{ id, path: `/frontmatter${pointer(segments)}` }]
  }
  return Object.entries(value).flatMap(([key, child]) =>
    frontmatterUses(child, [...segments, key], depth + 1),
  )
}

/**
 * The uses of an image in an entry of a locale other than the site's default that give no alt of
 * their own, of an image with no alt in that locale: readers there get the alt of another locale.
 */
export function assetAltViolations(check: AssetAltCheck): Violation[] {
  if (check.locale === check.defaultLocale) return []
  const uses: AssetUse[] = [
    ...frontmatterUses(check.markdown.frontmatter, []),
    ...check.markdown.extracted.images.flatMap((image): AssetUse[] => {
      const id = assetIdIn(image.src)
      if (id === null || hasText(image.alt)) return []
      return [
        image.line === undefined ? { id, path: '/body' } : { id, path: '/body', line: image.line },
      ]
    }),
  ]
  return uses.flatMap((use) => {
    const asset = check.assets.get(use.id)
    if (
      asset === undefined ||
      !asset.format.startsWith('image/') ||
      Object.hasOwn(asset.alts, check.locale)
    ) {
      return []
    }
    return [
      {
        contract: check.contract,
        severity: 'warning',
        path: use.path,
        message: `The image ${use.id} has no alt of its own here, and none in ${check.locale}: readers in ${check.locale} get the alt of another locale.`,
        fix: `Give the image its own alt here, or set the alt in ${check.locale} with update_asset { id, locale, alt }.`,
        code: 'images-have-alt.locale',
        params: { asset: use.id, locale: check.locale },
        ...(use.line === undefined ? {} : { line: use.line }),
      },
    ]
  })
}
