import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { getPlatformProxy, unstable_readConfig } from 'wrangler'

interface Bucket {
  get(key: string): Promise<{ text(): Promise<string> } | null>
  put(
    key: string,
    body: string,
    options: { onlyIf: { etagDoesNotMatch: string }; httpMetadata: { contentType: string } },
  ): Promise<unknown>
}

export interface Bindings {
  DB: {
    prepare(sql: string): { bind(site: string): { first(column: string): Promise<string | null> } }
  }
  BACKUPS?: Bucket
  MEDIA?: Bucket
}

export async function adopt(
  env: Bindings,
  site: string,
  created: string,
  dates: string[],
  apply: boolean,
) {
  const bucket = env.BACKUPS ?? env.MEDIA
  if (
    !bucket ||
    !/^([a-z0-9]+-)*[a-z0-9]+$/.test(site) ||
    Number.isNaN(Date.parse(created)) ||
    new Date(created).toISOString() !== created ||
    !dates.length ||
    dates.some((date) => !/^\d{4}-\d{2}-\d{2}$/.test(date))
  )
    throw new Error(
      'Specify a site, its verified UTC creation timestamp and the backup dates to copy.',
    )
  const actual = await env.DB.prepare('SELECT created_at FROM sites WHERE id=?1')
    .bind(site)
    .first('created_at')
  if (actual !== created) throw new Error('The D1 site does not match the verified creation.')
  const results = []
  for (const date of dates) {
    const key = `backups/${site}/${date}.json`
    const source = await bucket.get(key)
    if (!source) throw new Error('Missing ' + key)
    const body = await source.text()
    let backup
    try {
      backup = JSON.parse(body)
    } catch {
      throw new Error('Invalid JSON in ' + key)
    }
    if (
      backup?.hollware !== 'backup/2' ||
      backup.site !== site ||
      typeof backup.at !== 'string' ||
      !backup.at.startsWith(date + 'T') ||
      Number.isNaN(Date.parse(backup.at)) ||
      new Date(backup.at).toISOString() !== backup.at ||
      backup.at < created
    )
      throw new Error('Unverified backup ' + key)
    const target = `backups/${site}@${created}/${date}.json`
    const status = !apply
      ? 'verified'
      : (await bucket.put(target, body, {
            onlyIf: { etagDoesNotMatch: '*' },
            httpMetadata: { contentType: 'application/json' },
          })) === null
        ? 'kept'
        : 'copied'
    results.push({ target, status })
  }
  return results
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values, positionals } = parseArgs({
    options: { config: { type: 'string' }, apply: { type: 'boolean' } },
    allowPositionals: true,
  })
  const [site, created, ...dates] = positionals
  if (!site || !created || !values.config)
    throw new Error(
      'Usage: node scripts/adopt-backups.ts --config <wrangler.jsonc> <site> <verified-created-at> <date>... [--apply]',
    )
  const config = unstable_readConfig({ config: values.config })
  const db = config.d1_databases.find((x) => x.binding === 'DB')
  const bucket =
    config.r2_buckets.find((x) => x.binding === 'BACKUPS') ??
    config.r2_buckets.find((x) => x.binding === 'MEDIA')
  if (!db?.remote || !bucket?.remote)
    throw new Error('Use a dedicated Wrangler config with remote DB and remote BACKUPS or MEDIA.')
  const proxy = await getPlatformProxy<Bindings>({ configPath: values.config, envFiles: [] })
  try {
    console.table(await adopt(proxy.env, site, created, dates, values.apply === true))
  } finally {
    await proxy.dispose()
  }
}
