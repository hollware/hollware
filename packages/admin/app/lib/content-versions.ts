import type { Output } from './api.ts'

type ContentVersions = Output<'get_structure'>['definition']['contentVersions']
type Edition = ContentVersions[string]['versions'][string]

export interface VersionRow extends Edition {
  readonly name: string
  readonly aliases: readonly string[]
}

export function familyOf(collection: string): string {
  return collection.split('@')[0] ?? collection
}

export function versionRows(versions: ContentVersions, collection: string): VersionRow[] {
  const family = versions[familyOf(collection)]
  if (family === undefined) return []
  const aliases = Object.entries(family.aliases)
  return Object.entries(family.versions)
    .filter(([, edition]) => edition.state !== 'deleted')
    .map(([name, edition]) => ({
      ...edition,
      name,
      aliases: aliases.filter(([, key]) => key === edition.key).map(([alias]) => alias),
    }))
    .sort((a, b) => a.order - b.order)
}

export function deletable(rows: readonly VersionRow[]): string[] {
  return rows.filter((row) => !row.aliases.includes('stable')).map((row) => row.key)
}

export function redirectTargets(rows: readonly VersionRow[], key: string): string[] {
  return rows
    .filter((row) => row.key !== key && row.state === 'ready' && row.visibility !== 'private')
    .map((row) => row.key)
}

export function restorable(rows: readonly VersionRow[]): string[] {
  return rows
    .filter((row) => row.state === 'ready' && row.maintenance !== 'archived')
    .map((row) => row.key)
}

export function portTargets(rows: readonly VersionRow[], key: string): string[] {
  return restorable(rows).filter((one) => one !== key)
}

export function comparable(rows: readonly VersionRow[]): string[] {
  return rows.filter((row) => row.state === 'ready').map((row) => row.key)
}

export function versionEntryPath(
  collection: string,
  key: string,
  page: { readonly locale: string; readonly slug: string },
): string {
  return `/entries/${familyOf(collection)}/${page.locale}/${page.slug}?contentVersion=${encodeURIComponent(key)}`
}

type Comparison = Output<'compare_content_versions'>

export function appendComparison(before: Comparison | null, page: Comparison): Comparison {
  if (before === null) return page
  return {
    ...page,
    onlyIn: {
      from: [...before.onlyIn.from, ...page.onlyIn.from],
      to: [...before.onlyIn.to, ...page.onlyIn.to],
    },
    changed: [...before.changed, ...page.changed],
    identical: [...before.identical, ...page.identical],
  }
}

type Ported = Output<'port_change'>

export interface PortCounts {
  readonly ported: number
  readonly waiting: number
  readonly unchanged: number
  readonly missing: readonly string[]
  readonly archived: readonly string[]
}

export function portCounts(answer: Ported): PortCounts {
  return {
    ported: answer.ported?.length ?? 0,
    waiting: answer.conflicts?.length ?? 0,
    unchanged: answer.unchanged?.length ?? 0,
    missing: answer.missing ?? [],
    archived: answer.archived ?? [],
  }
}
