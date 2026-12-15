import { HollwareError } from '@hollware/core'

import type { AssetUsagePosition, AssetUsageRow } from '../ports.ts'
import { entryPath } from './event.ts'
import type { OperationContext, OperationHandler } from './types.ts'

const SEGMENT = /^(?:\.([A-Za-z_$][\w$]*)|\."((?:[^"\\]|\\.)*)"|\[(\d+)\])/

function pointerOf(source: AssetUsageRow['source'], jsonPath: string): string {
  const segments: string[] = source === 'frontmatter' ? ['frontmatter'] : ['document']
  let rest = jsonPath.slice(1)
  while (rest !== '') {
    const match = SEGMENT.exec(rest)
    if (match === null) break
    const [whole, plain, quoted, index] = match
    segments.push(plain ?? index ?? String(JSON.parse(`"${quoted ?? ''}"`)))
    rest = rest.slice(whole.length)
  }
  return segments
    .map((segment) => `/${segment.replaceAll('~', '~0').replaceAll('/', '~1')}`)
    .join('')
}

function cursorOf(position: AssetUsagePosition): string {
  return btoa(`${position.rank}|${position.id}`).replaceAll('=', '')
}

function positionOf(cursor: string | undefined): AssetUsagePosition | null {
  if (cursor === undefined) return null
  const text = (() => {
    try {
      return atob(cursor)
    } catch {
      return ''
    }
  })()
  const match = /^([0-2])\|(ras_[0-9A-Z]{26})$/.exec(text)
  if (match === null) {
    throw new HollwareError(
      'invalid_input',
      'The cursor is not valid for this listing.',
      'Pass the nextCursor of the previous answer unchanged, or leave cursor out to start from the first page.',
    )
  }
  return { rank: Number(match[1]), id: match[2] ?? '' }
}

function usageOf(context: OperationContext, row: AssetUsageRow, assetAlt: string) {
  const collection = context.site.collections.get(row.entry.collection)
  return {
    entry: {
      ...row.entry,
      path:
        collection === undefined
          ? null
          : entryPath(collection, row.entry.locale, row.entry.slugPath),
    },
    state: row.state,
    revision: row.revisionId,
    changeset: row.changesetId,
    path: pointerOf(row.source, row.jsonPath),
    kind: row.kind,
    section: row.section,
    ownAlt: row.ownAlt,
    alt: row.ownAlt ?? assetAlt,
  }
}

export const listAssetUsages: OperationHandler<'list_asset_usages'> = async (input, context) => {
  const found = await context.store.assetUsages(context.site.key, {
    assetId: input.id,
    locale: input.locale ?? null,
    limit: input.limit + 1,
    after: positionOf(input.cursor),
    withoutOwnAlt: false,
  })
  if (found === null) return { outcome: 'not_found' }
  const page = found.usages.slice(0, input.limit)
  const last = page.at(-1)
  return {
    outcome: 'ok',
    usages: page.map((row) => usageOf(context, row, found.alt)),
    counts: found.counts,
    nextCursor:
      found.usages.length > input.limit && last !== undefined ? cursorOf(last.position) : null,
  }
}
