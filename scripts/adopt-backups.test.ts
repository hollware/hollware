import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vite-plus/test'
import { getPlatformProxy } from 'wrangler'
import { adopt, type Bindings } from './adopt-backups.ts'

it('only copies verified legacy backups into an empty key for the named site creation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'adopt-'))
  const configPath = join(dir, 'wrangler.json')
  writeFileSync(
    configPath,
    JSON.stringify({
      name: 'test',
      compatibility_date: '2026-10-01',
      d1_databases: [{ binding: 'DB', database_name: 'test', database_id: 'local' }],
      r2_buckets: [{ binding: 'BACKUPS', bucket_name: 'test' }],
    }),
  )
  const proxy = await getPlatformProxy<
    Bindings & {
      DB: { exec(sql: string): Promise<unknown> }
      BACKUPS: { put(key: string, body: string): Promise<unknown> }
    }
  >({ configPath, persist: false, remoteBindings: false })
  try {
    const { env } = proxy
    const created = '2026-01-02T00:00:00.000Z'
    await env.DB.exec(
      `CREATE TABLE sites(id TEXT,created_at TEXT,deleted_at TEXT); INSERT INTO sites VALUES ('docs','${created}',NULL)`,
    )
    const source = 'backups/docs/2026-01-03.json'
    const target = 'backups/docs@2026-01-02T00:00:00.000Z/2026-01-03.json'
    const run = (apply = true) => adopt(env, 'docs', created, ['2026-01-03'], apply)
    const body = JSON.stringify({
      hollware: 'backup/2',
      site: 'docs',
      at: '2026-01-03T03:00:00.000Z',
    })
    await env.BACKUPS.put(source, body)
    await expect(
      adopt(env, 'docs', '2026-01-01T00:00:00.000Z', ['2026-01-03'], true),
    ).rejects.toThrow('D1 site')
    await expect(run(false)).resolves.toEqual([{ target, status: 'verified' }])
    expect(await env.BACKUPS.get(target)).toBeNull()
    await env.DB.exec("UPDATE sites SET deleted_at='2026-02-01T00:00:00.000Z' WHERE id='docs'")
    await expect(run()).resolves.toEqual([{ target, status: 'copied' }])
    expect(await (await env.BACKUPS.get(source))?.text()).toBe(body)
    await env.BACKUPS.put(source, body + ' ')
    await expect(run()).resolves.toEqual([{ target, status: 'kept' }])
    expect(await (await env.BACKUPS.get(target))?.text()).toBe(body)
    await env.BACKUPS.put(source, 'bad')
    await expect(run()).rejects.toThrow('Invalid JSON in ' + source)
    await env.BACKUPS.put(source, body.replace('docs', 'other'))
    await expect(run()).rejects.toThrow('Unverified backup')
    await env.BACKUPS.put('backups/docs/2026-01-01.json', body.replace('01-03', '01-01'))
    await expect(adopt(env, 'docs', created, ['2026-01-01'], true)).rejects.toThrow(
      'Unverified backup',
    )
  } finally {
    await proxy.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})
