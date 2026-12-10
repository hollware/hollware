import { describe, expect, it } from 'vite-plus/test'

import { d1, failed, fakeWrangler, ok } from './support/fake-wrangler.ts'
import { run } from './support/io.ts'
import { tempDirs } from './support/project.ts'

const temp = tempDirs()

const STARTER = `{
  "compatibility_flags": ["no_nodejs_compat", "no_nodejs_compat_v2", "global_fetch_strictly_public"],
  "assets": { "directory": "node_modules/@hollware/admin/dist/client" },
  "vars": { "HOLLWARE_PUBLIC_URL": "http://localhost:5199" },
  "kv_namespaces": [{ "binding": "OAUTH_KV" }],
  "durable_objects": { "bindings": [{ "name": "SITES", "class_name": "SiteStore" }] },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["SiteStore"] }],
  "r2_buckets": [
    { "binding": "MEDIA", "bucket_name": "my-hollware-media" },
    { "binding": "BACKUPS", "bucket_name": "my-hollware-backups" },
  ],
  "images": { "binding": "IMAGES" },
  "triggers": { "crons": ["* * * * *"] },
  "queues": {
    "producers": [{ "binding": "EVENTS", "queue": "hollware-events" }],
    "consumers": [
      { "queue": "hollware-events", "max_retries": 5, "dead_letter_queue": "hollware-events-dlq" },
      { "queue": "hollware-events-dlq" },
    ],
  },
  "ratelimits": [{ "name": "HOLLWARE_RATE_LIMIT", "namespace_id": "1001", "simple": { "limit": 60, "period": 60 } }],
  "d1_databases": [
    { "binding": "DB", "database_name": "x", "migrations_dir": "node_modules/@hollware/server/migrations" },
  ],
}
`

const INSTALLED = {
  'node_modules/@hollware/server/migrations/0000_init.sql': 'CREATE TABLE t (id TEXT);',
  'node_modules/@hollware/admin/dist/client/admin/index.html': '<!doctype html>',
}

const NONE_PENDING = '✅ No migrations to apply!'

const DEV_URL_OFF = ok('Public access via the r2.dev URL is disabled.')
const NO_DOMAINS = ok(
  "Listing custom domains connected to bucket 'b'...\nThere are no custom domains connected to this bucket.",
)
const PRIVATE = [DEV_URL_OFF, NO_DOMAINS, DEV_URL_OFF, NO_DOMAINS]

describe('hollware doctor', () => {
  it('passes a project like the starter, migrated and with an owner', async () => {
    const wrangler = fakeWrangler(ok(NONE_PENDING), d1([{ id: 'usr_1', site: 'blog' }]))
    const cwd = temp.make({ 'wrangler.jsonc': STARTER, ...INSTALLED })

    const { code, out, err } = await run(['doctor'], { cwd, wrangler: wrangler.run })

    expect(err).toEqual([])
    expect(code).toBe(0)
    expect(out).toEqual([
      [
        'ok    compatibility_flags has no_nodejs_compat, no_nodejs_compat_v2, global_fetch_strictly_public',
        'ok    HOLLWARE_PUBLIC_URL is http://localhost:5199',
        'ok    the D1 binding "DB" has 1 migrations',
        'ok    the KV binding "OAUTH_KV" is there',
        'ok    the Durable Object binding "SITES" holds a SiteStore for each site',
        'ok    the R2 bucket "MEDIA" keeps the images of the sites',
        'ok    the R2 bucket "BACKUPS" keeps the daily backups, apart from the images',
        'ok    the Images binding "IMAGES" converts each image once, by the media setting of its site',
        'ok    the cron runs * * * * *',
        'ok    the queue "hollware-events" carries the events of publications',
        'ok    the queue "hollware-events-dlq" keeps the events given up on, for the admin to send again',
        'ok    the rate limit "HOLLWARE_RATE_LIMIT" guards sign-in and tokens',
        'ok    the admin is built, in the static assets',
        'ok    the local database has every migration',
        'ok    the local database has an owner',
      ].join('\n'),
      'Everything Hollware needs is in place.',
    ])
  })

  it('says which secret of a sign-in provider the local project does not set, and passes once .dev.vars has it', async () => {
    const worker = `createHollware({ auth: { providers: [
      { kind: 'google', clientId: 'g', clientSecret: 'GOOGLE_CLIENT_SECRET' },
      { kind: 'github', clientId: 'h', "clientSecret": "GITHUB_CLIENT_SECRET" },
    ] } })`
    const missing = temp.make({ 'wrangler.jsonc': STARTER, 'src/worker.ts': worker, ...INSTALLED })
    const set = temp.make({
      'wrangler.jsonc': STARTER,
      'src/worker.ts': worker,
      '.dev.vars': 'GOOGLE_CLIENT_SECRET=x\nGITHUB_CLIENT_SECRET=y\n',
      ...INSTALLED,
    })
    const owner = () => fakeWrangler(ok(NONE_PENDING), d1([{ id: 'usr_1', site: 'blog' }]))

    const without = await run(['doctor'], { cwd: missing, wrangler: owner().run })
    const withThem = await run(['doctor'], { cwd: set, wrangler: owner().run })
    const remote = await run(['doctor', '--remote'], {
      cwd: missing,
      wrangler: fakeWrangler(
        ok(NONE_PENDING),
        d1([{ id: 'usr_1' }]),
        failed('not logged in'),
        ...PRIVATE,
      ).run,
    })

    expect(without.code).toBe(1)
    expect(without.out[0]?.split('\n')).toContain(
      'FAIL  the config names GITHUB_CLIENT_SECRET, GOOGLE_CLIENT_SECRET, which neither .dev.vars nor vars sets, so sign-in through that provider fails',
    )
    expect(withThem.code).toBe(0)
    expect(withThem.out[0]?.split('\n')).toContain(
      'ok    the secrets of the sign-in providers are set: GITHUB_CLIENT_SECRET, GOOGLE_CLIENT_SECRET',
    )
    expect([remote.code, remote.out[0]?.includes('provider')]).toEqual([0, false])
  })

  it('says each problem of the config with its fix', async () => {
    const wrangler = fakeWrangler(ok(NONE_PENDING), d1([{ id: 'usr_1' }]))
    const cwd = temp.make({
      'wrangler.jsonc': `{ "compatibility_flags": ["no_nodejs_compat"], "vars": { "HOLLWARE_PUBLIC_URL": "cms" }, "assets": { "directory": "node_modules/@hollware/admin/dist/client" } }`,
    })

    const { code, out, err } = await run(['doctor'], { cwd, wrangler: wrangler.run })

    expect(code).toBe(1)
    expect(out[0]?.split('\n')).toEqual([
      'FAIL  compatibility_flags lacks no_nodejs_compat_v2, global_fetch_strictly_public',
      '      Add "no_nodejs_compat_v2", "global_fetch_strictly_public" to compatibility_flags in wrangler.jsonc.',
      'FAIL  HOLLWARE_PUBLIC_URL is missing or is no http or https URL',
      '      Set vars.HOLLWARE_PUBLIC_URL in wrangler.jsonc to the public URL of the Worker, such as https://cms.example.com.',
      'FAIL  there is no D1 binding "DB"',
      '      Add it to d1_databases in wrangler.jsonc, as the starter has it.',
      'FAIL  there is no KV binding "OAUTH_KV", which the OAuth server needs',
      '      Add { "binding": "OAUTH_KV" } to kv_namespaces in wrangler.jsonc.',
      'FAIL  there is no Durable Object binding "SITES" of the class SiteStore, where each site keeps its content',
      '      Add "durable_objects": { "bindings": [{ "name": "SITES", "class_name": "SiteStore" }] } and "migrations": [{ "tag": "v1", "new_sqlite_classes": ["SiteStore"] }] to wrangler.jsonc, and export { SiteStore } from \'@hollware/server\' in the main module, as the starter has them.',
      'FAIL  there is no R2 bucket "MEDIA", so upload_asset answers unavailable',
      '      Add { "binding": "MEDIA", "bucket_name": "<name>-media" } to r2_buckets in wrangler.jsonc; hollware deploy creates the bucket.',
      'ok    there is no R2 bucket "BACKUPS": the daily backups share the bucket of the images (add { "binding": "BACKUPS", "bucket_name": "<name>-backups" } to r2_buckets to keep them apart)',
      'ok    there is no Images binding "IMAGES": images are kept as they come, unconverted (add "images": { "binding": "IMAGES" } to convert them)',
      'FAIL  there is no cron trigger, so scheduled entries are never published',
      '      Add "triggers": { "crons": ["* * * * *"] } to wrangler.jsonc, as the starter has it.',
      'FAIL  there is no queue producer "EVENTS", so webhooks and IndexNow wait for the cron',
      '      Add the producer { "binding": "EVENTS", "queue": "<name>-events" } and its consumer to queues in wrangler.jsonc, as the starter has them.',
      'FAIL  there is no rate limit "HOLLWARE_RATE_LIMIT", so sign-in and the token endpoint take any number of tries',
      '      Add { "name": "HOLLWARE_RATE_LIMIT", "namespace_id": "1001", "simple": { "limit": 60, "period": 60 } } to ratelimits in wrangler.jsonc.',
      'FAIL  the static assets do not hold the admin',
      '      Install the dependencies; assets.directory of wrangler.jsonc must be "node_modules/@hollware/admin/dist/client".',
      'ok    the local database has every migration',
      'ok    the local database has an owner',
    ])
    expect(err).toEqual(['hollware doctor: 10 problems to fix.'])
  })

  it('says when SITES is bound to another class or script, or SiteStore has no SQLite migration', async () => {
    const answers = []
    for (const config of [
      STARTER.replace('"class_name": "SiteStore"', '"class_name": "Other"'),
      STARTER.replace('"class_name": "SiteStore"', '"class_name": "SiteStore", "script_name": "x"'),
      STARTER.replace(
        '"new_sqlite_classes": ["SiteStore"]',
        '"new_sqlite_classes": ["Other"], "new_classes": ["SiteStore"]',
      ),
    ]) {
      const wrangler = fakeWrangler(ok(NONE_PENDING), d1([{ id: 'usr_1' }]))
      const cwd = temp.make({ 'wrangler.jsonc': config, ...INSTALLED })
      const { code, out } = await run(['doctor'], { cwd, wrangler: wrangler.run })
      answers.push([code, ...(out[0]?.split('\n').filter((line) => line.startsWith('FAIL')) ?? [])])
    }

    expect(answers).toEqual([
      [
        1,
        'FAIL  there is no Durable Object binding "SITES" of the class SiteStore, where each site keeps its content',
      ],
      [
        1,
        'FAIL  there is no Durable Object binding "SITES" of the class SiteStore, where each site keeps its content',
      ],
      [1, 'FAIL  no migration of wrangler.jsonc makes SiteStore a class with SQLite storage'],
    ])
  })

  it('says when the events queue has a producer but nothing here consumes it', async () => {
    const wrangler = fakeWrangler(ok(NONE_PENDING), d1([{ id: 'usr_1' }]))
    const cwd = temp.make({
      'wrangler.jsonc': STARTER.replace(
        /"consumers": \[[^\]]*\]/,
        '"consumers": [{ "queue": "another-queue" }]',
      ),
      ...INSTALLED,
    })

    const { code, out } = await run(['doctor'], { cwd, wrangler: wrangler.run })

    expect(code).toBe(1)
    expect(out[0]?.split('\n')).toContain(
      'FAIL  the queue "hollware-events" has no consumer here, so its events are never delivered',
    )
  })

  it('says when the dead-letter queue of the events is missing, or nothing here consumes it', async () => {
    const answers = []
    for (const consumers of [
      '"consumers": [{ "queue": "hollware-events", "max_retries": 5 }]',
      '"consumers": [{ "queue": "hollware-events", "dead_letter_queue": "hollware-events-dlq" }]',
    ]) {
      const wrangler = fakeWrangler(ok(NONE_PENDING), d1([{ id: 'usr_1' }]))
      const cwd = temp.make({
        'wrangler.jsonc': STARTER.replace(/"consumers": \[[^\]]*\]/, consumers),
        ...INSTALLED,
      })
      const { code, out } = await run(['doctor'], { cwd, wrangler: wrangler.run })
      answers.push([code, ...(out[0]?.split('\n').filter((line) => line.includes('dlq')) ?? [])])
    }

    expect(answers).toEqual([
      [
        1,
        'FAIL  the consumer of "hollware-events" has no "dead_letter_queue": "hollware-events-dlq", so an event it gives up on is lost',
        '      Give the consumer of "hollware-events" "dead_letter_queue": "hollware-events-dlq", and add the consumer { "queue": "hollware-events-dlq" } to queues in wrangler.jsonc, as the starter has them.',
      ],
      [
        1,
        'FAIL  nothing here consumes "hollware-events-dlq", so the events given up on are lost after four days',
        '      Give the consumer of "hollware-events" "dead_letter_queue": "hollware-events-dlq", and add the consumer { "queue": "hollware-events-dlq" } to queues in wrangler.jsonc, as the starter has them.',
      ],
    ])
  })

  it('says how big the remote database is, as wrangler d1 info tells it', async () => {
    const sized = fakeWrangler(
      ok(NONE_PENDING),
      d1([{ id: 'usr_1' }]),
      ok('{"name":"x","database_size":12345678}'),
      ...PRIVATE,
    )
    const silent = fakeWrangler(
      ok(NONE_PENDING),
      d1([{ id: 'usr_1' }]),
      failed('not logged in'),
      ...PRIVATE,
    )
    const cwd = temp.make({ 'wrangler.jsonc': STARTER, ...INSTALLED })

    const told = await run(['doctor', '--remote'], { cwd, wrangler: sized.run })
    const unknown = await run(['doctor', '--remote'], { cwd, wrangler: silent.run })

    expect(told.out[0]?.split('\n').at(-3)).toBe(
      'ok    the remote database holds 12.3 MB, of the 500 MB a D1 database holds on the Free plan, or 10 GB on Paid',
    )
    expect(sized.calls.at(2)?.args).toEqual(['d1', 'info', 'DB', '--json'])
    expect(unknown.out[0]?.split('\n').at(-3)).toBe(
      'ok    wrangler did not say how big the remote database is',
    )
  })

  it('says what the database lacks: its migrations first, then its owner', async () => {
    const pending = fakeWrangler(
      ok(
        'Migrations to be applied:\n┌──────────┐\n│ Name     │\n├──────────┤\n│ 0007.sql │\n└──────────┘\n',
      ),
      ...PRIVATE,
    )
    const noOwner = fakeWrangler(ok(NONE_PENDING), d1([]))
    const cwd = temp.make({ 'wrangler.jsonc': STARTER, ...INSTALLED })

    const first = await run(['doctor', '--remote'], { cwd, wrangler: pending.run })
    const second = await run(['doctor'], { cwd, wrangler: noOwner.run })

    expect(first.code).toBe(1)
    expect(first.out[0]?.split('\n').slice(-4, -2)).toEqual([
      'FAIL  the remote database lacks 1 migration',
      '      Run "hollware migrate --remote".',
    ])
    expect(pending.calls.map((call) => call.args)[0]).toEqual([
      'd1',
      'migrations',
      'list',
      'DB',
      '--remote',
    ])
    expect(second.out[0]?.split('\n').slice(-2)).toEqual([
      'FAIL  the local database has no owner yet',
      '      Run "hollware init --site <key> --local", with the key your site is to have, such as my-site.',
    ])
    expect(second.err).toEqual(['hollware doctor: 1 problem to fix.'])
  })

  it('checks with wrangler that no R2 bucket of the remote project is open to the internet', async () => {
    const cwd = temp.make({ 'wrangler.jsonc': STARTER, ...INSTALLED })
    const database = () => [ok(NONE_PENDING), d1([{ id: 'usr_1' }]), ok('{}')]
    const closed = fakeWrangler(...database(), ...PRIVATE)
    const open = fakeWrangler(
      ...database(),
      ok("Public access is enabled at 'https://pub-0123.r2.dev'."),
      NO_DOMAINS,
      DEV_URL_OFF,
      ok("Listing custom domains connected to bucket 'b'...\nfiles.example.com  active"),
    )
    const unknown = fakeWrangler(...database(), failed('not logged in'))

    const passed = await run(['doctor', '--remote'], { cwd, wrangler: closed.run })
    const failedOpen = await run(['doctor', '--remote'], { cwd, wrangler: open.run })
    const failedUnknown = await run(['doctor', '--remote'], { cwd, wrangler: unknown.run })

    expect(passed.code).toBe(0)
    expect(passed.out[0]?.split('\n').slice(-2)).toEqual([
      'ok    the R2 bucket "my-hollware-media" is reached only through the Worker: no r2.dev URL, no custom domain',
      'ok    the R2 bucket "my-hollware-backups" is reached only through the Worker: no r2.dev URL, no custom domain',
    ])
    expect(closed.calls.slice(3).map((call) => call.args)).toEqual([
      ['r2', 'bucket', 'dev-url', 'get', 'my-hollware-media'],
      ['r2', 'bucket', 'domain', 'list', 'my-hollware-media'],
      ['r2', 'bucket', 'dev-url', 'get', 'my-hollware-backups'],
      ['r2', 'bucket', 'domain', 'list', 'my-hollware-backups'],
    ])
    expect(failedOpen.code).toBe(1)
    expect(failedOpen.out[0]?.split('\n').slice(-4)).toEqual([
      'FAIL  the R2 bucket "my-hollware-media" may be open to the internet: wrangler did not confirm that its r2.dev URL is off',
      '      Run "wrangler r2 bucket dev-url disable my-hollware-media" and remove what "wrangler r2 bucket domain list my-hollware-media" lists: the Worker serves the files, and backups and originals only to a token.',
      'FAIL  the R2 bucket "my-hollware-backups" may be open to the internet: wrangler did not confirm that it has no custom domain',
      '      Run "wrangler r2 bucket dev-url disable my-hollware-backups" and remove what "wrangler r2 bucket domain list my-hollware-backups" lists: the Worker serves the files, and backups and originals only to a token.',
    ])
    expect(failedUnknown.code).toBe(1)
    expect(failedUnknown.out[0]).toContain(
      'FAIL  the R2 bucket "my-hollware-media" may be open to the internet: wrangler did not confirm that its r2.dev URL is off and it has no custom domain',
    )
  })
})
