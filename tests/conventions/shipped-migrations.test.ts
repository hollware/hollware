import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import {
  checkShippedMigrations,
  checkShippedSiteSql,
  type ShippedMigrationsInput,
  type SiteSql,
} from '../guards/shipped-migrations.ts'
import { describeViolations } from '../guards/types.ts'
import { REPO_ROOT } from '../support/repo.ts'

const MIGRATIONS = 'packages/server/migrations'

const SITE_SQL = 'packages/server/src/site/migrations.ts'

function git(...args: string[]): string {
  const result = spawnSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  return result.stdout
}

function blobsOf(ids: readonly string[]): Map<string, string> {
  const result = spawnSync('git', ['cat-file', '--batch'], {
    cwd: REPO_ROOT,
    input: `${ids.join('\n')}\n`,
    maxBuffer: 256 * 1024 * 1024,
  })
  if (result.status !== 0) throw new Error(`git cat-file --batch failed: ${String(result.stderr)}`)
  const out = result.stdout
  const blobs = new Map<string, string>()
  let at = 0
  for (const id of ids) {
    const end = out.indexOf(0x0a, at)
    const size = Number(out.subarray(at, end).toString('utf8').split(' ')[2])
    blobs.set(id, out.subarray(end + 1, end + 1 + size).toString('utf8'))
    at = end + 1 + size + 1
  }
  return blobs
}

function serverTags(): string[] {
  const tags = git('tag', '--list', '@hollware/server@*').split('\n').filter(Boolean).sort()
  if (tags.length === 0) {
    throw new Error(
      'This clone holds no tag @hollware/server@*, as a clone with --no-tags or a shallow one: run git fetch origin --tags',
    )
  }
  return tags
}

function shippedReleases() {
  const listed = serverTags().map((tag) => ({
    tag,
    entries: git('ls-tree', `${tag}:${MIGRATIONS}`)
      .split('\n')
      .map((line) => /^\d+ blob ([0-9a-f]+)\t(.+\.sql)$/.exec(line))
      .filter((match) => match !== null)
      .map(([, id = '', name = '']) => ({ id, name })),
  }))
  const blobs = blobsOf([...new Set(listed.flatMap((release) => release.entries.map((e) => e.id)))])
  return listed.map(({ tag, entries }) => ({
    tag,
    files: Object.fromEntries(entries.map(({ id, name }) => [name, blobs.get(id) ?? ''])),
  }))
}

async function siteSqlOf(text: string): Promise<SiteSql> {
  const module = await import(
    `data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(text))}`
  )
  return {
    baselineVersion: module.SITE_BASELINE_VERSION,
    baseline: module.SITE_BASELINE,
    migrations: module.SITE_MIGRATIONS,
  }
}

function shippedSiteSql() {
  const tags = git('grep', '-l', 'SITE_BASELINE_VERSION =', ...serverTags(), '--', SITE_SQL)
    .split('\n')
    .filter(Boolean)
    .map((line) => line.slice(0, line.indexOf(':')))
  return Promise.all(
    tags.map(async (tag) => ({ tag, sql: await siteSqlOf(git('show', `${tag}:${SITE_SQL}`)) })),
  )
}

describe('shipped migrations', { timeout: 60_000 }, () => {
  it('no migration that a release of @hollware/server shipped has changed', () => {
    const releases = shippedReleases()
    expect(releases.map((release) => release.tag)).toEqual(
      expect.arrayContaining(['@hollware/server@0.0.1', '@hollware/server@0.0.2']),
    )
    const directory = join(REPO_ROOT, MIGRATIONS)
    const current = Object.fromEntries(
      readdirSync(directory)
        .filter((name) => name.endsWith('.sql'))
        .map((name) => [name, readFileSync(join(directory, name), 'utf8')]),
    )
    expect(describeViolations(checkShippedMigrations({ releases, current }))).toEqual([])
  })

  it('no SQL that a release of @hollware/server ran in the store of a site has changed', async () => {
    const releases = await shippedSiteSql()
    expect(releases.map((release) => release.tag)).toEqual(
      expect.arrayContaining(['@hollware/server@2.3.1', '@hollware/server@3.0.3']),
    )
    const current = await siteSqlOf(readFileSync(join(REPO_ROOT, SITE_SQL), 'utf8'))
    expect(describeViolations(checkShippedSiteSql({ releases, current }))).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    const init = 'CREATE TABLE a (id TEXT);\n'
    const releases: ShippedMigrationsInput['releases'] = [
      { tag: '@hollware/server@0.1.0', files: { '0000_init.sql': init } },
      { tag: '@hollware/server@0.2.0', files: { '0000_init.sql': init, '0001_more.sql': 'X;\n' } },
    ]

    it('accepts shipped files that are unchanged, next to new ones', () => {
      expect(
        checkShippedMigrations({
          releases,
          current: { '0000_init.sql': init, '0001_more.sql': 'X;\n', '0002_new.sql': 'Y;\n' },
        }),
      ).toEqual([])
    })

    it('reports an edited file once, naming every release that shipped it', () => {
      expect(
        checkShippedMigrations({
          releases,
          current: { '0000_init.sql': `${init}-- a comment\n`, '0001_more.sql': 'X;\n' },
        }),
      ).toEqual([
        {
          rule: 'shipped-migrations/edited',
          file: 'packages/server/migrations/0000_init.sql',
          message:
            'shipped by @hollware/server@0.1.0, @hollware/server@0.2.0 and changed since: never edit a shipped migration; fix forward with a new one',
        },
      ])
    })

    it('reports a removed file', () => {
      expect(checkShippedMigrations({ releases, current: { '0000_init.sql': init } })).toEqual([
        {
          rule: 'shipped-migrations/removed',
          file: 'packages/server/migrations/0001_more.sql',
          message:
            'shipped by @hollware/server@0.2.0 and now missing: a shipped migration stays, and a change goes in a new migration',
        },
      ])
    })

    describe('the SQL of the store of a site', () => {
      const shipped: SiteSql = { baselineVersion: 3, baseline: ['A'], migrations: [['B'], ['C']] }
      const found = (current: SiteSql) =>
        checkShippedSiteSql({
          releases: [{ tag: '@hollware/server@1.0.0', sql: shipped }],
          current,
        }).map(({ rule, message }) => [rule, message.split(' is not ')[0]])
      const rule = 'shipped-migrations/site-edited'

      it('accepts a new migration, and a baseline of a higher version that takes some in', () => {
        expect(found({ ...shipped, migrations: [['B'], ['C'], ['D']] })).toEqual([])
        expect(found({ baselineVersion: 4, baseline: ['A', 'B'], migrations: [['C']] })).toEqual([])
      })

      it('reports an edited or missing migration, by the version it leads to', () => {
        expect(found({ ...shipped, migrations: [['B '], ['C']] })).toEqual([
          [rule, 'the migration to version 4'],
        ])
        expect(found({ ...shipped, migrations: [['B']] })).toEqual([
          [rule, 'the migration to version 5'],
        ])
        expect(found({ baselineVersion: 4, baseline: ['A', 'B'], migrations: [['X']] })).toEqual([
          [rule, 'the migration to version 5'],
        ])
      })

      it('names the file, the release and the way forward', () => {
        expect(
          checkShippedSiteSql({
            releases: [{ tag: '@hollware/server@1.0.0', sql: shipped }],
            current: { ...shipped, migrations: [['B'], ['C ']] },
          }),
        ).toEqual([
          {
            rule,
            file: 'packages/server/src/site/migrations.ts',
            message:
              'the migration to version 5 is not the one @hollware/server@1.0.0 shipped: a store that ran it never runs it again, so add a migration; only a higher SITE_BASELINE_VERSION replaces SITE_BASELINE',
          },
        ])
      })

      it('reports a baseline edited in its version, or of a lower one', () => {
        expect(found({ ...shipped, baseline: ['A '] })).toEqual([[rule, 'SITE_BASELINE']])
        expect(
          found({ baselineVersion: 2, baseline: ['A'], migrations: [['Z'], ['B'], ['C']] }),
        ).toEqual([[rule, 'SITE_BASELINE']])
      })
    })
  })
})
