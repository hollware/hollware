import type { Violation } from './types.ts'

export interface ShippedMigrationsInput {
  releases: readonly { tag: string; files: Readonly<Record<string, string>> }[]
  current: Readonly<Record<string, string>>
}

export function checkShippedMigrations(input: ShippedMigrationsInput): Violation[] {
  const shippedBy = new Map<string, { tags: string[]; text: string }>()
  for (const release of input.releases) {
    for (const [name, text] of Object.entries(release.files)) {
      const known = shippedBy.get(name)
      if (known === undefined) shippedBy.set(name, { tags: [release.tag], text })
      else known.tags.push(release.tag)
    }
  }
  const violations: Violation[] = []
  for (const [name, { tags, text }] of [...shippedBy].sort(([a], [b]) => a.localeCompare(b))) {
    const file = `packages/server/migrations/${name}`
    const releases = tags.join(', ')
    const current = input.current[name]
    if (current === undefined) {
      violations.push({
        rule: 'shipped-migrations/removed',
        file,
        message: `shipped by ${releases} and now missing: a shipped migration stays, and a change goes in a new migration`,
      })
    } else if (current !== text) {
      violations.push({
        rule: 'shipped-migrations/edited',
        file,
        message: `shipped by ${releases} and changed since: never edit a shipped migration; fix forward with a new one`,
      })
    }
  }
  return violations
}

export interface SiteSql {
  baselineVersion: number
  baseline: readonly string[]
  migrations: readonly (readonly string[])[]
}

export interface ShippedSiteSqlInput {
  releases: readonly { tag: string; sql: SiteSql }[]
  current: SiteSql
}

const SITE_SQL = 'packages/server/src/site/migrations.ts'

export function checkShippedSiteSql({ releases, current }: ShippedSiteSqlInput): Violation[] {
  const versionOf = ({ baselineVersion, migrations }: SiteSql, version: number) =>
    JSON.stringify(migrations[version - baselineVersion - 1])
  return releases.flatMap(({ tag, sql }) => {
    const report = (what: string): Violation => ({
      rule: 'shipped-migrations/site-edited',
      file: SITE_SQL,
      message: `${what} is not the one ${tag} shipped: a store that ran it never runs it again, so add a migration; only a higher SITE_BASELINE_VERSION replaces SITE_BASELINE`,
    })
    const lowered = sql.baselineVersion > current.baselineVersion
    const rewritten =
      sql.baselineVersion === current.baselineVersion &&
      JSON.stringify(sql.baseline) !== JSON.stringify(current.baseline)
    const edited = sql.migrations
      .map((_, index) => sql.baselineVersion + index + 1)
      .filter(
        (version) =>
          version > current.baselineVersion &&
          versionOf(sql, version) !== versionOf(current, version),
      )
    return [
      ...(lowered || rewritten ? [report('SITE_BASELINE')] : []),
      ...edited.map((version) => report(`the migration to version ${version}`)),
    ]
  })
}
