import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { convertToWranglerConfig, loadAndParseConfig } from '@cloudflare/config'
import { describe, expect, it } from 'vite-plus/test'
import { TOOLS } from '../src/convert/project.ts'
import { run } from './support/io.ts'
import { tempDirs } from './support/project.ts'

const FIXTURES = join(import.meta.dirname, 'fixtures', 'convert')
const STARTER = join(import.meta.dirname, '..', '..', '..', 'templates', 'starter')
const CF = join(import.meta.dirname, '..', 'node_modules', 'cf')

const dirs = tempDirs()

function fixture(name: string): string {
  return readFileSync(join(FIXTURES, `${name}.jsonc`), 'utf8')
}

function starter251(): Record<string, string> {
  return JSON.parse(readFileSync(join(FIXTURES, 'starter-2.5.1.json'), 'utf8'))
}

function project(files: Record<string, string>): string {
  const dir = dirs.make(files)
  mkdirSync(join(dir, 'node_modules'))
  symlinkSync(CF, join(dir, 'node_modules', 'cf'))
  return realpathSync(dir)
}

function read(dir: string, file: string): string {
  return readFileSync(join(dir, file), 'utf8')
}

async function wranglerOf(dir: string, mode: string | undefined): Promise<Record<string, unknown>> {
  const { config } = await loadAndParseConfig(join(dir, 'cloudflare.config.ts'), {
    isPreview: false,
    mode,
  })
  return { ...convertToWranglerConfig(config) }
}

const DEPLOYED_JSONC = `{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "my-hollware",
  "main": "src/worker.ts",
  // The custom domain of the Worker: Cloudflare makes its DNS record and its certificate.
  "routes": [{ "pattern": "cms.example.com", "custom_domain": true }],
  "compatibility_date": "2026-10-06",
  "compatibility_flags": [
    "no_nodejs_compat",
    "no_nodejs_compat_v2",
    "global_fetch_strictly_public",
  ],
  "observability": { "enabled": true, "head_sampling_rate": 1 },
  "triggers": { "crons": ["* * * * *"] },
  "queues": {
    "producers": [{ "binding": "EVENTS", "queue": "hollware-events" }],
    "consumers": [
      { "queue": "hollware-events", "max_retries": 5, "dead_letter_queue": "hollware-events-dlq" },
      { "queue": "hollware-events-dlq" },
    ],
  },
  "assets": {
    "directory": "node_modules/@hollware/admin/dist/client",
    "binding": "ASSETS",
    "run_worker_first": ["/*", "!/admin/assets/*"],
  },
  // Commit this: hollware deploy wrote it.
  "vars": {
    "HOLLWARE_PUBLIC_URL": "https://cms.example.com", // the public URL
  },
  "kv_namespaces": [{ "binding": "OAUTH_KV", "id": "0f1e2d3c4b5a69788796a5b4c3d2e1f0" }],
  "ratelimits": [
    {
      "name": "HOLLWARE_RATE_LIMIT",
      "namespace_id": "1001",
      "simple": { "limit": 60, "period": 60 },
    },
  ],
  "durable_objects": { "bindings": [{ "name": "SITES", "class_name": "SiteStore" }] },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["SiteStore"] }],
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "my-hollware",
      "database_id": "4b0c8f6e-2d1a-4c3b-9e8f-7a6b5c4d3e2f",
      "migrations_dir": "node_modules/@hollware/server/migrations",
    },
  ],
  "r2_buckets": [
    { "binding": "MEDIA", "bucket_name": "my-hollware-media" },
    /* The daily backups,
       apart from the images. */
    { "binding": "BACKUPS", "bucket_name": "my-hollware-backups" },
  ],
  "images": { "binding": "IMAGES" },
}
`

const DEPLOYED = `import { bindings, defineConfig, exports, triggers } from 'cf/config'
import * as entrypoint from './src/worker.ts' with { type: 'cf-worker' }

export default defineConfig({
  worker: {
    name: 'my-hollware',
    compatibilityDate: '2026-10-06',
    compatibilityFlags: ['no_nodejs_compat', 'no_nodejs_compat_v2', 'global_fetch_strictly_public'],
    entrypoint,
    observability: { enabled: true, headSamplingRate: 1 },
    domains: [
      // The custom domain of the Worker: Cloudflare makes its DNS record and its certificate.
      'cms.example.com',
    ],
    assets: { runWorkerFirst: ['/*', '!/admin/assets/*'] },
    triggers: [
      triggers.scheduled({ schedule: '* * * * *' }),
      triggers.queue({
        name: 'hollware-events',
        maxRetries: 5,
        deadLetterQueue: 'hollware-events-dlq',
      }),
      triggers.queue({ name: 'hollware-events-dlq' }),
    ],
    env: {
      // Commit this: hollware deploy wrote it.
      // the public URL
      HOLLWARE_PUBLIC_URL: bindings.text('https://cms.example.com'),
      EVENTS: bindings.queue({ name: 'hollware-events' }),
      ASSETS: bindings.assets(),
      OAUTH_KV: bindings.kv({ id: '0f1e2d3c4b5a69788796a5b4c3d2e1f0' }),
      HOLLWARE_RATE_LIMIT: bindings.rateLimit({
        namespace: '1001',
        simple: { limit: 60, period: 60 },
      }),
      SITES: bindings.durableObject({ worker: 'my-hollware', exportName: 'SiteStore' }),
      DB: bindings.d1({ name: 'my-hollware', id: '4b0c8f6e-2d1a-4c3b-9e8f-7a6b5c4d3e2f' }),
      MEDIA: bindings.r2({ name: 'my-hollware-media' }),
      // The daily backups,
      // apart from the images.
      BACKUPS: bindings.r2({ name: 'my-hollware-backups' }),
      IMAGES: bindings.images(),
    },
    exports: {
      SiteStore: exports.durableObject({ storage: 'sqlite' }),
    },
  },
})
`

const METRICS_OFF = `import { defineWranglerConfig } from 'wrangler/experimental-config'

export default defineWranglerConfig({ sendMetrics: false })
`

const PLAYGROUND_SHARED = {
  main: 'src/index.ts',
  compatibility_date: '2026-10-06',
  compatibility_flags: ['no_nodejs_compat', 'no_nodejs_compat_v2', 'global_fetch_strictly_public'],
  observability: { enabled: true, head_sampling_rate: 1 },
  assets: { binding: 'ASSETS', run_worker_first: ['/*', '!/admin/assets/*'] },
  exports: { SiteStore: { type: 'durable-object', storage: 'sqlite' } },
  images: { binding: 'IMAGES' },
}

describe('hollware convert-config', () => {
  it('turns the wrangler.jsonc of the 2.4.0 starter into the cloudflare.config.ts of this starter', async () => {
    const dir = project({ 'wrangler.jsonc': fixture('starter-2.4.0') })
    const outcome = await run(['convert-config'], { cwd: dir })
    expect(outcome.code).toBe(0)
    expect(read(dir, 'cloudflare.config.ts')).toBe(read(STARTER, 'cloudflare.config.ts'))
    expect(existsSync(join(dir, 'wrangler.jsonc'))).toBe(false)
    expect(existsSync(join(dir, 'wrangler.config.ts'))).toBe(false)
    expect(outcome.out[0]?.split('\n')[0]).toBe(
      'Wrote cloudflare.config.ts from wrangler.jsonc, and removed wrangler.jsonc.',
    )
  })

  it('keeps the ids, the domain, the public URL and the comments of a deployed starter', async () => {
    const dir = project({ 'wrangler.jsonc': DEPLOYED_JSONC })
    expect((await run(['convert-config'], { cwd: dir })).code).toBe(0)
    expect(read(dir, 'cloudflare.config.ts')).toBe(DEPLOYED)
  })

  it('binds what the deployed starter bound, as Wrangler reads it back', async () => {
    const dir = project({
      'wrangler.jsonc': DEPLOYED_JSONC,
      'src/worker.ts': 'export default {}\n',
    })
    await run(['convert-config'], { cwd: dir })
    const { main, ...config } = await wranglerOf(dir, undefined)
    expect(main).toBe(`${dir}/src/worker.ts`)
    expect(config).toEqual({
      name: 'my-hollware',
      compatibility_date: '2026-10-06',
      compatibility_flags: [
        'no_nodejs_compat',
        'no_nodejs_compat_v2',
        'global_fetch_strictly_public',
      ],
      observability: { enabled: true, head_sampling_rate: 1 },
      images: { binding: 'IMAGES' },
      kv_namespaces: [{ binding: 'OAUTH_KV', id: '0f1e2d3c4b5a69788796a5b4c3d2e1f0' }],
      d1_databases: [
        {
          binding: 'DB',
          database_name: 'my-hollware',
          database_id: '4b0c8f6e-2d1a-4c3b-9e8f-7a6b5c4d3e2f',
        },
      ],
      r2_buckets: [
        { binding: 'MEDIA', bucket_name: 'my-hollware-media' },
        { binding: 'BACKUPS', bucket_name: 'my-hollware-backups' },
      ],
      ratelimits: [
        { name: 'HOLLWARE_RATE_LIMIT', namespace_id: '1001', simple: { limit: 60, period: 60 } },
      ],
      durable_objects: {
        bindings: [{ name: 'SITES', class_name: 'SiteStore', script_name: 'my-hollware' }],
      },
      queues: {
        producers: [{ binding: 'EVENTS', queue: 'hollware-events' }],
        consumers: [
          { queue: 'hollware-events', dead_letter_queue: 'hollware-events-dlq', max_retries: 5 },
          { queue: 'hollware-events-dlq' },
        ],
      },
      vars: { HOLLWARE_PUBLIC_URL: 'https://cms.example.com' },
      assets: { binding: 'ASSETS', run_worker_first: ['/*', '!/admin/assets/*'] },
      exports: { SiteStore: { type: 'durable-object', storage: 'sqlite' } },
      routes: [{ pattern: 'cms.example.com', custom_domain: true }],
      triggers: { crons: ['* * * * *'] },
    })
  })

  it('makes each environment of the playground the Vite mode of its name', async () => {
    const dir = project({
      'wrangler.jsonc': fixture('playground'),
      'src/index.ts': 'export default {}\n',
    })
    expect((await run(['convert-config'], { cwd: dir })).code).toBe(0)
    expect(read(dir, 'wrangler.config.ts')).toBe(METRICS_OFF)

    const development = await wranglerOf(dir, 'development')
    expect(development).toEqual(await wranglerOf(dir, undefined))
    expect({ ...development, main: 'src/index.ts' }).toEqual({
      ...PLAYGROUND_SHARED,
      name: 'hollware-playground',
      vars: { HOLLWARE_PUBLIC_URL: 'http://localhost:5199' },
      secrets: { required: ['HOLLWARE_SECRET'] },
      kv_namespaces: [{ binding: 'OAUTH_KV', id: '00000000000000000000000000000000' }],
      d1_databases: [
        {
          binding: 'DB',
          database_name: 'hollware-playground',
          database_id: '00000000-0000-0000-0000-000000000000',
        },
      ],
      r2_buckets: [
        { binding: 'MEDIA', bucket_name: 'hollware-playground-media' },
        { binding: 'BACKUPS', bucket_name: 'hollware-playground-backups' },
      ],
      ratelimits: [
        { name: 'HOLLWARE_RATE_LIMIT', namespace_id: '1001', simple: { limit: 60, period: 60 } },
      ],
      services: [
        { binding: 'PROBE', service: 'hollware-playground', entrypoint: 'Probe' },
        { binding: 'OPS', service: 'hollware-playground', entrypoint: 'HollwareOps' },
      ],
      durable_objects: {
        bindings: [{ name: 'SITES', class_name: 'SiteStore', script_name: 'hollware-playground' }],
      },
      queues: {
        producers: [{ binding: 'EVENTS', queue: 'hollware-playground-events' }],
        consumers: [
          {
            queue: 'hollware-playground-events',
            dead_letter_queue: 'hollware-playground-events-dlq',
            max_retries: 5,
          },
          { queue: 'hollware-playground-events-dlq' },
        ],
      },
      triggers: { crons: ['* * * * *'] },
    })

    expect({ ...(await wranglerOf(dir, 'demo')), main: 'src/index.ts' }).toEqual({
      ...PLAYGROUND_SHARED,
      name: 'hollware-demo',
      placement: { mode: 'smart' },
      routes: [{ pattern: 'cms.demo.hollware.com', custom_domain: true }],
      ai: { binding: 'AI' },
      vars: {
        HOLLWARE_PUBLIC_URL: 'https://cms.demo.hollware.com',
        HOLLWARE_EMBEDDING_MODEL: '@cf/baai/bge-m3',
        HOLLWARE_EMAIL_FROM: 'Hollware <no-reply@hollware.com>',
      },
      secrets: { required: ['HOLLWARE_SECRET'] },
      send_email: [{ name: 'EMAIL', allowed_sender_addresses: ['no-reply@hollware.com'] }],
      vectorize: [{ binding: 'VECTORIZE', index_name: 'hollware-demo-bge-m3' }],
      kv_namespaces: [{ binding: 'OAUTH_KV', id: 'f4b6a249127848139b0cb6c400ce0e0c' }],
      d1_databases: [
        {
          binding: 'DB',
          database_name: 'hollware-demo',
          database_id: 'c11a42ee-5cf6-4809-911b-bd941affca6e',
        },
      ],
      r2_buckets: [{ binding: 'MEDIA', bucket_name: 'hollware-demo-media' }],
      ratelimits: [
        { name: 'HOLLWARE_RATE_LIMIT', namespace_id: '1101', simple: { limit: 60, period: 60 } },
      ],
      services: [
        { binding: 'AGENTS', service: 'hollware-agents-demo', entrypoint: 'HollwareAgents' },
      ],
      durable_objects: {
        bindings: [{ name: 'SITES', class_name: 'SiteStore', script_name: 'hollware-demo' }],
      },
      queues: {
        producers: [{ binding: 'EVENTS', queue: 'hollware-demo-events' }],
        consumers: [
          {
            queue: 'hollware-demo-events',
            dead_letter_queue: 'hollware-demo-events-dlq',
            max_retries: 5,
          },
          { queue: 'hollware-demo-events-dlq' },
        ],
      },
      triggers: { crons: ['* * * * *'] },
    })

    const staging = await wranglerOf(dir, 'staging')
    expect([staging['name'], staging['workers_dev'], staging['vars']]).toEqual([
      'hollware-staging',
      true,
      {
        HOLLWARE_PUBLIC_URL: 'https://hollware-staging.sergioazoc.workers.dev',
        HOLLWARE_EMBEDDING_MODEL: '@cf/baai/bge-m3',
      },
    ])
    expect(staging['d1_databases']).toEqual([
      {
        binding: 'DB',
        database_name: 'hollware-staging',
        database_id: '64b0a941-34ed-4da9-b439-22fcfd15d12a',
      },
    ])
    expect(staging['routes']).toBe(undefined)
  })

  it('names an environment without a name of its own after the Worker and the environment', async () => {
    const dir = project({
      'wrangler.jsonc': `{
  "name": "site",
  "main": "src/index.ts",
  "compatibility_date": "2026-10-06",
  "vars": { "PAGE_SIZE": 5 },
  "durable_objects": { "bindings": [{ "name": "ROOMS", "class_name": "Room" }] },
  "env": { "preview": { "vars": { "PAGE_SIZE": 2 } } },
}
`,
      'src/index.ts': 'export default {}\n',
    })
    await run(['convert-config'], { cwd: dir })
    const preview = await wranglerOf(dir, 'preview')
    expect([preview['name'], preview['vars'], preview['durable_objects']]).toEqual([
      'site-preview',
      { PAGE_SIZE: 2 },
      undefined,
    ])
    expect((await wranglerOf(dir, undefined))['durable_objects']).toEqual({
      bindings: [{ name: 'ROOMS', class_name: 'Room', script_name: 'site' }],
    })
  })

  it('converts the environments of the example Workers with their own Wrangler settings', async () => {
    const site = project({ 'wrangler.jsonc': fixture('worker-site'), 'src/index.ts': '' })
    await run(['convert-config'], { cwd: site })
    expect((await wranglerOf(site, 'demo'))['services']).toEqual([
      { binding: 'HOLLWARE', service: 'hollware-demo', entrypoint: 'Hollware' },
    ])
    expect((await wranglerOf(site, undefined))['vars']).toEqual({
      HOLLWARE_SITE: 'playground',
      PAGE_SIZE: 5,
    })
    const agents = project({ 'wrangler.jsonc': fixture('agents-worker'), 'src/index.ts': '' })
    await run(['convert-config'], { cwd: agents })
    const staging = await wranglerOf(agents, 'staging')
    expect([staging['name'], staging['workers_dev'], staging['kv_namespaces']]).toEqual([
      'hollware-agents-staging',
      false,
      [{ binding: 'AGENTS_KV', id: '6bb2386eb14f40178f283ea139de1b9e' }],
    ])
    expect(read(agents, 'wrangler.config.ts')).toBe(METRICS_OFF)
  })

  it('writes the other Wrangler settings to wrangler.config.ts, in camel case', async () => {
    const dir = dirs.make({
      'wrangler.jsonc': `{
  "name": "w",
  "compatibility_date": "2026-10-06",
  "send_metrics": false,
  "alias": { "a": "b" },
  "build": { "command": "make", "watch_dir": "src" },
  "keep_names": true,
}
`,
    })
    await run(['convert-config'], { cwd: dir })
    expect(read(dir, 'wrangler.config.ts'))
      .toBe(`import { defineWranglerConfig } from 'wrangler/experimental-config'

export default defineWranglerConfig({
  sendMetrics: false,
  alias: { a: 'b' },
  build: { command: 'make', watchDir: 'src' },
  keepNames: true,
})
`)
    expect(read(dir, 'cloudflare.config.ts')).toBe(`import { defineConfig } from 'cf/config'

export default defineConfig({
  worker: {
    name: 'w',
    compatibilityDate: '2026-10-06',
  },
})
`)
  })

  it('turns the Durable Object migrations into the classes the Worker exports at the end', async () => {
    const dir = dirs.make({
      'wrangler.jsonc': `{
  "name": "w",
  "compatibility_date": "2026-10-06",
  "migrations": [
    { "tag": "v1", "new_classes": ["Counter", "Old"] },
    { "tag": "v2", "renamed_classes": [{ "from": "Counter", "to": "Tally" }], "deleted_classes": ["Old"] },
    { "tag": "v3", "new_sqlite_classes": ["Room"] },
  ],
}
`,
    })
    await run(['convert-config'], { cwd: dir })
    expect(read(dir, 'cloudflare.config.ts')).toContain(`    exports: {
      Counter: exports.durableObject({ state: 'renamed', renamedTo: 'Tally' }),
      Old: exports.durableObject({ state: 'deleted' }),
      Tally: exports.durableObject({ storage: 'legacy-kv' }),
      Room: exports.durableObject({ storage: 'sqlite' }),
    },
`)
  })

  it('imports only the helpers it calls, whatever the comments and the values name', async () => {
    const dir = dirs.make({
      'wrangler.jsonc': `{
  "name": "w",
  "compatibility_date": "2026-10-06",
  "vars": {
    // see exports.durableObject and triggers.queue
    "A": "exports.worker"
  }
}
`,
    })
    await run(['convert-config'], { cwd: dir })
    expect(read(dir, 'cloudflare.config.ts').split('\n')[0]).toBe(
      "import { bindings, defineConfig } from 'cf/config'",
    )
  })

  it('puts a comment it cannot place above anything at the top of the file', async () => {
    const dir = dirs.make({
      'wrangler.jsonc': `// The project of the team.
{
  "name": "w",
  "compatibility_date": "2026-10-06",
  "vars": { "A": "a" },
  // left over at the end
}
`,
    })
    await run(['convert-config'], { cwd: dir })
    expect(read(dir, 'cloudflare.config.ts')).toBe(`// The project of the team.
// left over at the end
import { bindings, defineConfig } from 'cf/config'

export default defineConfig({
  worker: {
    name: 'w',
    compatibilityDate: '2026-10-06',
    env: {
      A: bindings.text('a'),
    },
  },
})
`)
  })

  it('moves the local state to .cloudflare/state, under the name Miniflare gives each database now', async () => {
    const d1 = '.wrangler/state/v3/d1/miniflare-D1DatabaseObject'
    const dir = project({
      'wrangler.jsonc': fixture('starter-2.4.0'),
      [`${d1}/e7352547963de7050bd7d94658afc4fe78b61811b7815da12d90be8e863abf4d.sqlite`]: 'rows',
      [`${d1}/e7352547963de7050bd7d94658afc4fe78b61811b7815da12d90be8e863abf4d.sqlite-wal`]: 'wal',
      '.wrangler/state/v3/do/my-hollware-SiteStore/site.sqlite': 'content',
      '.wrangler/hollware-backups/keep.sql': 'backup',
    })

    const outcome = await run(['convert-config'], { cwd: dir })

    const moved = '.cloudflare/state/v3/d1/miniflare-D1DatabaseObject'
    expect(outcome.out[0]?.split('\n').slice(0, 3)).toEqual([
      'Wrote cloudflare.config.ts from wrangler.jsonc, and removed wrangler.jsonc.',
      'Moved the local state of .wrangler/state to .cloudflare/state, where vp dev keeps it now.',
      'The local database DB keeps its content: Miniflare names it DB-my-hollware now, not DB.',
    ])
    expect([
      read(dir, `${moved}/302bf599c241bc344db11e78bd323b864bb20b1749474aab0999968f90324fcb.sqlite`),
      read(
        dir,
        `${moved}/302bf599c241bc344db11e78bd323b864bb20b1749474aab0999968f90324fcb.sqlite-wal`,
      ),
      read(dir, '.cloudflare/state/v3/do/my-hollware-SiteStore/site.sqlite'),
      read(dir, '.wrangler/hollware-backups/keep.sql'),
    ]).toEqual(['rows', 'wal', 'content', 'backup'])
    expect(existsSync(join(dir, '.wrangler', 'state', 'v3'))).toBe(false)
  })

  it('keeps wrangler.jsonc until the local state is moved, so running it again finishes the move', async () => {
    const d1 = '.wrangler/state/v3/d1/miniflare-D1DatabaseObject'
    const old = `${d1}/e7352547963de7050bd7d94658afc4fe78b61811b7815da12d90be8e863abf4d.sqlite`
    const dir = project({
      'wrangler.jsonc': fixture('starter-2.4.0'),
      [old]: 'rows',
      [`${old}-wal`]: 'wal',
      '.cloudflare/state': 'a file where the directory goes',
    })

    const first = await run(['convert-config'], { cwd: dir })
    const kept = existsSync(join(dir, 'wrangler.jsonc')) && read(dir, old) === 'rows'
    rmSync(join(dir, '.cloudflare', 'state'))
    const second = await run(['convert-config'], { cwd: dir })

    const now = `.cloudflare/state/v3/d1/miniflare-D1DatabaseObject/302bf599c241bc344db11e78bd323b864bb20b1749474aab0999968f90324fcb.sqlite`
    expect([first.code, kept, second.code]).toEqual([1, true, 0])
    expect(first.err[0]).toContain('and run hollware convert-config again: it goes on from here.')
    expect([read(dir, now), read(dir, `${now}-wal`)]).toEqual(['rows', 'wal'])
    expect(existsSync(join(dir, 'wrangler.jsonc'))).toBe(false)
  })

  it('finishes the names of the local databases of a state it had moved already', async () => {
    const objects = '.cloudflare/state/v3/d1/miniflare-D1DatabaseObject'
    const dir = project({
      'wrangler.jsonc': fixture('starter-2.4.0'),
      '.gitignore': '.cloudflare/\n',
      [`${objects}/e7352547963de7050bd7d94658afc4fe78b61811b7815da12d90be8e863abf4d.sqlite`]:
        'rows',
    })

    expect((await run(['convert-config'], { cwd: dir })).code).toBe(0)

    expect(
      read(
        dir,
        `${objects}/302bf599c241bc344db11e78bd323b864bb20b1749474aab0999968f90324fcb.sqlite`,
      ),
    ).toBe('rows')
  })

  it('keeps the name of a deployed database, and leaves a .cloudflare/state that exists already', async () => {
    const deployed = project({
      'wrangler.jsonc': DEPLOYED_JSONC,
      '.gitignore': '.cloudflare/\n',
      '.wrangler/state/v3/d1/miniflare-D1DatabaseObject/x.sqlite': 'rows',
    })
    const both = project({
      'wrangler.jsonc': fixture('starter-2.4.0'),
      '.gitignore': '.cloudflare/\n',
      '.wrangler/state/v3/d1/miniflare-D1DatabaseObject/x.sqlite': 'old',
      '.cloudflare/state/v3/d1/miniflare-D1DatabaseObject/y.sqlite': 'new',
    })

    const first = await run(['convert-config'], { cwd: deployed })
    const second = await run(['convert-config'], { cwd: both })

    expect(first.out[0]?.split('\n')[1]).toBe(
      'Moved the local state of .wrangler/state to .cloudflare/state, where vp dev keeps it now.',
    )
    expect(first.out[0]?.split('\n')[2]).toBe('')
    expect(read(deployed, '.cloudflare/state/v3/d1/miniflare-D1DatabaseObject/x.sqlite')).toBe(
      'rows',
    )
    expect(second.out[0]?.split('\n')[1]).toBe('')
    expect(read(both, '.wrangler/state/v3/d1/miniflare-D1DatabaseObject/x.sqlite')).toBe('old')
  })

  it('takes the tools of this starter in a project of the 2.5.1 starter', async () => {
    const dir = project(starter251())
    const outcome = await run(['convert-config'], { cwd: dir })
    expect(outcome.code).toBe(0)
    expect(JSON.parse(read(dir, 'package.json'))).toEqual({
      name: 'my-hollware',
      version: '0.0.0',
      private: true,
      type: 'module',
      scripts: {
        dev: 'vp dev',
        build: 'vp build',
        test: 'vp test',
        check: 'cf workers types && vp check',
        types: 'cf workers types',
        deploy: 'hollware deploy',
        doctor: 'hollware doctor',
      },
      dependencies: { '@hollware/core': '2.5.1', '@hollware/server': '2.5.1', zod: '4.6.7' },
      devDependencies: { ...TOOLS, '@hollware/admin': '2.5.1', hollware: '2.5.1' },
      overrides: { vite: '$vite' },
    })
    const before = JSON.parse(starter251()['tsconfig.json'] ?? '')
    expect(JSON.parse(read(dir, 'tsconfig.json'))).toEqual({
      compilerOptions: {
        ...before.compilerOptions,
        types: ['./.cloudflare/types/index.d.ts', '@cloudflare/vitest-plugin/types'],
      },
      include: ['.cloudflare/types/index.d.ts', 'src', 'test'],
    })
    expect(read(dir, '.gitignore')).toBe(read(STARTER, 'gitignore'))
    expect(read(dir, 'src/env.d.ts')).toBe(read(STARTER, 'src/env.d.ts'))
    const steps = (outcome.out[0] ?? '').split('\n').filter((line) => line.startsWith('  - '))
    expect(steps.map((line) => line.split(':')[0])).toEqual([
      '  - vite.config.ts',
      '  - vite.config.ts',
      '  - vite.config.ts',
      '  - vitest.config.ts',
    ])
  })

  it('asks for nothing by hand once vite.config.ts and vitest.config.ts are of this starter', async () => {
    const dir = project({
      ...starter251(),
      'vite.config.ts': read(STARTER, 'vite.config.ts'),
      'vitest.config.ts': read(STARTER, 'vitest.config.ts'),
    })
    const outcome = await run(['convert-config'], { cwd: dir })
    expect(outcome.out[0]).not.toContain('Change by hand')
  })

  it('keeps newer versions and scripts of its own, and names what a catalog pins', async () => {
    const dir = project({
      'wrangler.jsonc': fixture('starter-2.4.0'),
      '.gitignore': 'dist/',
      'worker-configuration.d.ts': 'mine',
      'tsconfig.json': '{ "include": ["src"] }',
      'package.json': `{
    "scripts": { "types": "wrangler types ./env.d.ts", "check": "eslint", "types:check": "wrangler types --check" },
    "devDependencies": { "@cloudflare/vite-plugin": "catalog:", "typescript": "6.0.3", "vite": "8.0.0", "wrangler": "99.0.0" }
}
`,
    })
    const outcome = await run(['convert-config'], { cwd: dir })
    expect(read(dir, 'package.json')).toBe(`{
    "scripts": {
        "types": "wrangler types ./env.d.ts",
        "check": "eslint"
    },
    "devDependencies": {
        "@cloudflare/vite-plugin": "catalog:",
        "cf": "${TOOLS['cf']}",
        "typescript": "${TOOLS['typescript']}",
        "vite": "8.0.0",
        "wrangler": "99.0.0"
    }
}
`)
    expect(read(dir, '.gitignore')).toBe('dist/\n.cloudflare/\n')
    expect(read(dir, 'worker-configuration.d.ts')).toBe('mine')
    expect(existsSync(join(dir, 'src/env.d.ts'))).toBe(false)
    expect(outcome.out[0]).toContain(
      `at least: @cloudflare/vite-plugin ${TOOLS['@cloudflare/vite-plugin']}.`,
    )
    expect(outcome.out[0]).toContain('the script "types" runs "wrangler types ./env.d.ts"')
    expect(outcome.out[0]).toContain('  - tsconfig.json: add "./.cloudflare/types/index.d.ts"')
  })

  it('removes the types Wrangler generated, and writes nothing with --dry-run', async () => {
    const files = {
      ...starter251(),
      'worker-configuration.d.ts':
        '/* eslint-disable */\n// Generated by Wrangler by running `x`\n',
    }
    const dry = project(files)
    const wet = project(files)
    const mine = project({ ...files, 'worker-configuration.d.ts': 'declare const MINE: string\n' })
    const outcome = await run(['convert-config', '--dry-run'], { cwd: dry })
    await run(['convert-config'], { cwd: wet })
    expect(outcome.out.slice(1, -1).map((line) => line.split(':')[0])).toEqual([
      'package.json',
      'tsconfig.json',
      'worker-configuration.d.ts',
      'src/env.d.ts',
      '.gitignore',
      'Change by hand',
    ])
    for (const [path, content] of Object.entries(files)) expect(read(dry, path)).toBe(content)
    expect(existsSync(join(dry, 'src/env.d.ts'))).toBe(false)
    expect(existsSync(join(wet, 'worker-configuration.d.ts'))).toBe(false)
    await run(['convert-config'], { cwd: mine })
    expect(read(mine, 'worker-configuration.d.ts')).toBe('declare const MINE: string\n')
  })

  it('changes no file when wrangler.jsonc or package.json cannot be read', async () => {
    const unknown = project({ ...starter251(), 'wrangler.jsonc': '{ "name": "w" }' })
    const broken = project({ ...starter251(), 'package.json': '{' })
    expect((await run(['convert-config'], { cwd: unknown })).code).toBe(1)
    expect((await run(['convert-config'], { cwd: broken })).err[0]).toContain(
      'package.json is not valid JSON',
    )
    expect(read(unknown, 'package.json')).toBe(starter251()['package.json'])
    expect(existsSync(join(broken, 'cloudflare.config.ts'))).toBe(false)
    expect(existsSync(join(broken, 'wrangler.jsonc'))).toBe(true)
  })

  it('binds the secrets of a Secrets Store, as Wrangler reads them back', async () => {
    const secret = { binding: 'TOKEN', store_id: '18b901f1d8ca4cf4', secret_name: 'TOKEN_STAGING' }
    const dir = project({
      'wrangler.jsonc': JSON.stringify({
        name: 'w',
        main: 'src/worker.ts',
        compatibility_date: '2026-10-06',
        env: { staging: { secrets_store_secrets: [secret] } },
      }),
      'src/worker.ts': 'export default {}\n',
    })
    expect((await run(['convert-config'], { cwd: dir })).code).toBe(0)
    expect((await wranglerOf(dir, 'staging'))['secrets_store_secrets']).toEqual([secret])
  })

  it('changes nothing when it runs again', async () => {
    const dir = project({ 'wrangler.jsonc': fixture('playground') })
    await run(['convert-config'], { cwd: dir })
    const config = read(dir, 'cloudflare.config.ts')
    const again = await run(['convert-config'], { cwd: dir })
    expect(again).toEqual({
      code: 0,
      out: ['The project already uses cloudflare.config.ts: there is nothing to convert.'],
      err: [],
    })
    expect(read(dir, 'cloudflare.config.ts')).toBe(config)
    expect(read(dir, 'wrangler.config.ts')).toBe(METRICS_OFF)
  })

  it('finishes a run that wrote cloudflare.config.ts but left wrangler.jsonc', async () => {
    const dir = dirs.make({
      'wrangler.jsonc': fixture('starter-2.4.0'),
      'cloudflare.config.ts': read(STARTER, 'cloudflare.config.ts'),
    })
    expect((await run(['convert-config'], { cwd: dir })).code).toBe(0)
    expect(existsSync(join(dir, 'wrangler.jsonc'))).toBe(false)
    expect(read(dir, 'cloudflare.config.ts')).toBe(read(STARTER, 'cloudflare.config.ts'))
  })

  it('refuses to replace a cloudflare.config.ts of its own', async () => {
    const dir = dirs.make({
      'wrangler.jsonc': fixture('starter-2.4.0'),
      'cloudflare.config.ts': 'export default {}\n',
    })
    expect(await run(['convert-config'], { cwd: dir })).toEqual({
      code: 1,
      out: [],
      err: [
        'hollware convert-config: cloudflare.config.ts exists already and differs from what wrangler.jsonc converts to: compare them, keep one, and remove the other.',
      ],
    })
    expect(read(dir, 'cloudflare.config.ts')).toBe('export default {}\n')
    expect(existsSync(join(dir, 'wrangler.jsonc'))).toBe(true)
  })

  it('refuses to replace a wrangler.config.ts of its own', async () => {
    const dir = dirs.make({
      'wrangler.jsonc': fixture('worker-site'),
      'wrangler.config.ts': 'export default {}\n',
    })
    expect((await run(['convert-config'], { cwd: dir })).err).toEqual([
      'hollware convert-config: wrangler.config.ts exists already and differs from the Wrangler settings of wrangler.jsonc: merge them by hand.',
    ])
    expect(existsSync(join(dir, 'cloudflare.config.ts'))).toBe(false)
  })

  it('prints what it would write with --dry-run, and writes nothing', async () => {
    const dir = dirs.make({ 'wrangler.jsonc': fixture('starter-2.4.0') })
    const outcome = await run(['convert-config', '--dry-run'], { cwd: dir })
    expect(outcome.out).toEqual([
      `cloudflare.config.ts:\n${read(STARTER, 'cloudflare.config.ts')}`,
      '.gitignore: .cloudflare/.',
      'Nothing was written. Without --dry-run, wrangler.jsonc is removed.',
    ])
    expect(existsSync(join(dir, 'cloudflare.config.ts'))).toBe(false)
    expect(existsSync(join(dir, 'wrangler.jsonc'))).toBe(true)
  })

  it('names every key it cannot convert, and writes nothing', async () => {
    const dir = dirs.make({
      'wrangler.jsonc': `{
  "name": "w",
  "compatibility_date": "2026-10-06",
  "keep_vars": true,
  "kv_namespaces": [{ "binding": "KV", "id": "a", "preview_id": "b" }],
  "d1_databases": [{ "binding": "OTHER", "database_name": "o", "migrations_dir": "migrations" }],
  "env": { "x": { "unsafe": {}, "minify": true } },
}
`,
    })
    expect((await run(['convert-config'], { cwd: dir })).err).toEqual([
      'hollware convert-config: wrangler.jsonc has what hollware convert-config cannot convert: keep_vars, kv_namespaces[0].preview_id, d1_databases[0].migrations_dir, env.x.unsafe, env.x.minify. Convert it by hand, or with "cf migrate --wrangler-config wrangler.jsonc".',
    ])
    expect(existsSync(join(dir, 'cloudflare.config.ts'))).toBe(false)
    expect(existsSync(join(dir, 'wrangler.jsonc'))).toBe(true)
  })

  it('does not read wrangler.toml', async () => {
    const dir = dirs.make({ 'wrangler.toml': 'name = "w"\n' })
    expect((await run(['convert-config'], { cwd: dir })).err).toEqual([
      'hollware convert-config: wrangler.toml is not read: convert it to wrangler.jsonc first, or use "cf migrate --wrangler-config wrangler.toml".',
    ])
  })
})
