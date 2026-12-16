import type { ListedTool } from './mcp.ts'

export const LIFECYCLE: Readonly<Record<string, string>> = {
  create_changeset: 'open_change',
  request_review: 'commit_change',
  get_changeset: 'get_change',
}

const BATCHES: Readonly<Record<string, string>> = { apply_change: 'patches', read_site: 'reads' }

export type Kept = 'same' | 'equivalent' | 'lost'

export interface Row {
  readonly tool: string
  readonly kept: Kept
  readonly via: string | null
  readonly route: string
}

export interface Inventory {
  readonly full: number
  readonly editorial: number
  readonly same: number
  readonly equivalent: number
  readonly lost: number
  readonly rows: readonly Row[]
}

const VARIANT = /: ([a-z_]+)(?: in the ChangeSet)?\.$/

function variantsOf(tool: ListedTool): [string, string][] {
  const list = BATCHES[tool.name]
  if (list === undefined) return []
  const properties = tool.inputSchema['properties']
  const items =
    typeof properties === 'object' && properties !== null
      ? (properties as Record<string, { items?: { oneOf?: unknown[] } }>)[list]?.items?.oneOf
      : undefined
  if (!Array.isArray(items)) throw new Error(`${tool.name} lists no ${list}`)
  return items.map((item) => {
    const variant = item as { description?: string; properties?: { kind?: { const?: string } } }
    const kind = variant.properties?.kind?.const
    const operation = VARIANT.exec(variant.description ?? '')?.[1]
    if (kind === undefined || operation === undefined) {
      throw new Error(`${tool.name} has a ${list} variant that names no operation`)
    }
    return [operation, `${tool.name} ${list} kind ${kind}`]
  })
}

export function inventoryOf(
  full: readonly ListedTool[],
  editorial: readonly ListedTool[],
): Inventory {
  const names = new Set(editorial.map((tool) => tool.name))
  const fullNames = new Set(full.map((tool) => tool.name))
  for (const [from, to] of Object.entries(LIFECYCLE)) {
    if (!fullNames.has(from) || !names.has(to)) {
      throw new Error(`the listings have no ${from} on /mcp or no ${to} on /mcp/editorial`)
    }
  }
  const variants = new Map(editorial.flatMap(variantsOf))
  const rows = [...full]
    .map((tool) => tool.name)
    .sort()
    .map((tool): Row => {
      if (names.has(tool)) {
        return { tool, kept: 'same', via: tool, route: `${tool} on /mcp/editorial, as it is` }
      }
      const variant = variants.get(tool)
      if (variant !== undefined) {
        return { tool, kept: 'equivalent', via: variant, route: `call ${variant}` }
      }
      const lifecycle = LIFECYCLE[tool]
      if (lifecycle !== undefined) {
        return { tool, kept: 'equivalent', via: lifecycle, route: `call ${lifecycle}` }
      }
      return { tool, kept: 'lost', via: null, route: 'stays on /mcp, with a token of its scopes' }
    })
  const count = (kept: Kept) => rows.filter((row) => row.kept === kept).length
  return {
    full: full.length,
    editorial: editorial.length,
    same: count('same'),
    equivalent: count('equivalent'),
    lost: count('lost'),
    rows,
  }
}

export function markdownOf(inventory: Inventory): string {
  return [
    `${inventory.full} tools on /mcp, ${inventory.editorial} on /mcp/editorial: ${inventory.same} the same, ${inventory.equivalent} with an editorial equivalent, ${inventory.lost} lost.`,
    '',
    '| Tool of /mcp | On /mcp/editorial | Route |',
    '| --- | --- | --- |',
    ...inventory.rows.map(
      (row) =>
        `| \`${row.tool}\` | ${row.via === null ? 'lost' : `\`${row.via}\``} | ${row.route} |`,
    ),
    '',
  ].join('\n')
}
