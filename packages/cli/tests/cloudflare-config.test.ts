import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

import {
  derivedWranglerConfig,
  localIdentifier,
  readProjectConfig,
  writeDerivedConfig,
} from '../src/cloudflare-config.ts'
import { CLOUDFLARE_CONFIG, tempDirs } from './support/project.ts'

const temp = tempDirs()

const STARTER = `import { bindings, defineConfig, exports, triggers } from 'cf/config'
import * as entrypoint from './src/worker.ts' with { type: 'cf-worker' }

export default defineConfig(({ mode }) => ({
  worker: {
    name: mode === 'staging' ? 'my-hollware-staging' : 'my-hollware',
    compatibilityDate: '2026-10-06',
    entrypoint,
    triggers: [triggers.scheduled({ schedule: '* * * * *' })],
    env: {
      HOLLWARE_PUBLIC_URL: bindings.text('http://localhost:5199'),
      SITES: bindings.durableObject({ worker: 'my-hollware', exportName: 'SiteStore' }),
      DB: bindings.d1({ name: 'my-hollware' }),
    },
    exports: { SiteStore: exports.durableObject({ storage: 'sqlite' }) },
  },
}))
`

const SERVER = {
  'node_modules/@hollware/server/package.json': '{ "name": "@hollware/server" }',
  'node_modules/@hollware/server/migrations/0000_init.sql': 'CREATE TABLE t (id TEXT);',
}

describe('readProjectConfig', () => {
  it('reads cloudflare.config.ts in the mode it is given, in the shape of a Wrangler config', async () => {
    const cwd = temp.make({ 'cloudflare.config.ts': STARTER })

    const production = await readProjectConfig(cwd, undefined)
    const staging = await readProjectConfig(cwd, 'staging')

    expect(production?.wrangler).toEqual({
      name: 'my-hollware',
      main: join(realpathSync(cwd), 'src', 'worker.ts'),
      compatibility_date: '2026-10-06',
      vars: { HOLLWARE_PUBLIC_URL: 'http://localhost:5199' },
      d1_databases: [{ binding: 'DB', database_name: 'my-hollware' }],
      durable_objects: {
        bindings: [{ name: 'SITES', class_name: 'SiteStore', script_name: 'my-hollware' }],
      },
      exports: { SiteStore: { type: 'durable-object', storage: 'sqlite' } },
      triggers: { crons: ['* * * * *'] },
    })
    expect(staging?.wrangler['name']).toBe('my-hollware-staging')
    expect(await readProjectConfig(temp.make(), undefined)).toBe(undefined)
  })

  it('takes sendMetrics from wrangler.config.ts', async () => {
    const cwd = temp.make({
      'cloudflare.config.ts': CLOUDFLARE_CONFIG,
      'wrangler.config.ts': 'export default ({ mode }) => ({ sendMetrics: mode === "x" })\n',
    })
    expect((await readProjectConfig(cwd, 'x'))?.wrangler['send_metrics']).toBe(true)
    expect((await readProjectConfig(cwd, undefined))?.wrangler['send_metrics']).toBe(false)
  })

  it('says why a config cannot be loaded', async () => {
    const cwd = temp.make({ 'cloudflare.config.ts': 'export default {\n' })
    await expect(readProjectConfig(cwd, undefined)).rejects.toThrow(
      'cloudflare.config.ts could not be loaded:',
    )
  })
})

describe('the Wrangler config the CLI derives', () => {
  it('names the local database as vp dev does, by its id or by binding and worker', () => {
    expect(localIdentifier('DB', 'my-hollware')).toBe('DB-my-hollware')
    expect(localIdentifier('DB', undefined)).toBe('DB-worker')
  })

  it('gives DB the migrations of @hollware/server and, locally, the database of vp dev', async () => {
    const cwd = temp.make({ 'cloudflare.config.ts': STARTER, ...SERVER })
    const project = await readProjectConfig(cwd, undefined)
    if (project === undefined) throw new Error('no config')
    const migrations = join(realpathSync(cwd), 'node_modules', '@hollware', 'server', 'migrations')

    expect(derivedWranglerConfig(cwd, project, true)['d1_databases']).toEqual([
      {
        binding: 'DB',
        database_name: 'my-hollware',
        migrations_dir: migrations,
        preview_database_id: 'DB-my-hollware',
      },
    ])
    expect(derivedWranglerConfig(cwd, project, false)['d1_databases']).toEqual([
      { binding: 'DB', database_name: 'my-hollware', migrations_dir: migrations },
    ])
  })

  it('keeps the id of a database it has, locally too, and leaves migrations out when @hollware/server is not installed', async () => {
    const cwd = temp.make({ 'cloudflare.config.ts': CLOUDFLARE_CONFIG })
    const project = await readProjectConfig(cwd, undefined)
    if (project === undefined) throw new Error('no config')

    expect(derivedWranglerConfig(cwd, project, true)['d1_databases']).toEqual([
      {
        binding: 'DB',
        database_name: 'my-hollware',
        database_id: '00000000-0000-0000-0000-000000000000',
        preview_database_id: '00000000-0000-0000-0000-000000000000',
      },
    ])
  })

  it('writes it under .wrangler/hollware, one file for local commands and one for remote ones', async () => {
    const cwd = temp.make({ 'cloudflare.config.ts': CLOUDFLARE_CONFIG })
    const project = await readProjectConfig(cwd, undefined)
    if (project === undefined) throw new Error('no config')

    const local = writeDerivedConfig(cwd, project, true)
    const remote = writeDerivedConfig(cwd, project, false)

    expect([local, remote]).toEqual([
      join(cwd, '.wrangler', 'hollware', 'wrangler.local.json'),
      join(cwd, '.wrangler', 'hollware', 'wrangler.json'),
    ])
    expect(JSON.parse(readFileSync(remote, 'utf8'))).toEqual({
      name: 'my-hollware',
      compatibility_date: '2026-10-06',
      d1_databases: [
        {
          binding: 'DB',
          database_name: 'my-hollware',
          database_id: '00000000-0000-0000-0000-000000000000',
        },
      ],
    })
  })
})
