import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseFlags } from '../args.ts'
import { chooseTarget, query, resolveDatabase } from '../d1.ts'
import { CliError } from '../errors.ts'
import type { Io } from '../io.ts'
import { parseJsonc } from '../jsonc.ts'
import { parseSiteKey, quote, sitesQuery } from '../sql.ts'
import { checkConfig } from './doctor.ts'
import { chooseSite, WHERE_OPTIONS } from './token.ts'

export const MOVE_SITE_USAGE = [
  'Usage: hollware move-site [--site <key>] [--local | --remote] [--database <name>]',
  '',
  'Moves the content of a site from the D1 database to its SiteStore, the Durable Object that',
  'keeps it from then on. This marks the site as moving; within a minute the cron copies it,',
  'checks the copy and switches the site. Until then its reads keep working and its writes',
  'answer unavailable. Run it again to see where the move is.',
  '',
  'Options:',
  '  --site <key>       The site (default: the only site of the database)',
  '  --local            Use the local database (the default)',
  '  --remote           Use the database in Cloudflare',
  '  --database <name>  The D1 database, by name or binding (default: the binding "DB" of wrangler.jsonc)',
  '  --help             Show this help',
].join('\n')

function bindsSites(cwd: string): void {
  const file = join(cwd, 'wrangler.jsonc')
  const config: unknown = existsSync(file) ? parseJsonc(readFileSync(file, 'utf8')) : null
  const finding =
    typeof config === 'object' && config !== null && !Array.isArray(config)
      ? checkConfig(cwd, config as Record<string, unknown>).find(
          (check) => check.name === 'sites-binding',
        )
      : undefined
  if (finding?.ok !== true) {
    throw new CliError(
      `the Worker has no SiteStore to move the site to. ${finding?.fix ?? `Run hollware move-site in the directory of the project, next to its wrangler.jsonc.`}`,
    )
  }
}

export async function moveSite(argv: readonly string[], io: Io): Promise<number> {
  const { values } = parseFlags({
    args: [...argv],
    allowPositionals: false,
    options: WHERE_OPTIONS,
  })
  if (values.help === true) {
    io.out(MOVE_SITE_USAGE)
    return 0
  }
  const siteFlag = values.site === undefined ? undefined : parseSiteKey(values.site)
  const target = chooseTarget(values)
  const database = resolveDatabase(io.cwd, values.database)
  bindsSites(io.cwd)
  const [siteRows = []] = await query(io.wrangler, database, target, sitesQuery())
  const site = chooseSite(siteRows, siteFlag)
  const [, rows = []] = await query(
    io.wrangler,
    database,
    target,
    `UPDATE sites SET store = 'moving' WHERE id = ${quote(site)} AND store = 'd1'; SELECT store FROM sites WHERE id = ${quote(site)};`,
  )
  const store = rows[0]?.['store']
  io.out(
    store === 'site'
      ? `The site "${site}" keeps its content in its SiteStore.`
      : `The site "${site}" moves to its SiteStore: the cron copies it within a minute, and its writes answer unavailable until then. Run hollware move-site again to see when it is done.`,
  )
  return 0
}
