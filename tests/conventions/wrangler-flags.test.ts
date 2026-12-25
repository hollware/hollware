import { describe, expect, it } from 'vite-plus/test'
import { exceptionValues, WORKERS_WITHOUT_EVENTS } from '../guards/exceptions.ts'
import { describeViolations } from '../guards/types.ts'
import { checkWranglerFlags } from '../guards/wrangler-flags.ts'
import { file } from '../support/fixtures.ts'
import { readWorkerConfigs } from '../support/worker-configs.ts'

describe('wrangler flags', () => {
  it('every Worker opts out of Node.js compatibility, and Hollware sends no wrangler telemetry', async () => {
    const configs = await readWorkerConfigs()
    expect(configs.map((config) => config.path)).toEqual([
      'apps/playground/cloudflare.config.ts',
      'apps/web/wrangler.jsonc',
      'examples/agents-worker/cloudflare.config.ts',
      'examples/astro-blog/cloudflare.config.ts',
      'examples/nuxt-blog/wrangler.jsonc',
      'examples/react-router-blog/cloudflare.config.ts',
      'examples/worker-site/cloudflare.config.ts',
      'packages/server/cloudflare.config.ts',
      'templates/starter/cloudflare.config.ts',
      'tests/conformance/worker/cloudflare.config.ts',
    ])
    expect(
      describeViolations(
        checkWranglerFlags({
          configs,
          workersWithoutEvents: exceptionValues(WORKERS_WITHOUT_EVENTS),
        }),
      ),
    ).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    const check = (path: string, text: string, workersWithoutEvents: string[] = []) =>
      checkWranglerFlags({ configs: [file(path, text)], workersWithoutEvents })

    it('accepts both opt-outs, in JSONC with comments, and telemetry off', () => {
      const text = [
        '{',
        '  // Node.js stays off.',
        '  "compatibility_flags": ["no_nodejs_compat", "no_nodejs_compat_v2"],',
        '  "send_metrics": false,',
        '}',
      ].join('\n')
      expect(check('apps/x/wrangler.jsonc', text)).toEqual([])
    })

    it('reports a config with one opt-out, or none, naming what is missing', () => {
      expect(
        check(
          'apps/x/wrangler.jsonc',
          '{ "compatibility_flags": ["no_nodejs_compat"], "send_metrics": false }',
        ),
      ).toEqual([
        {
          rule: 'wrangler-flags/node-compat',
          file: 'apps/x/wrangler.jsonc',
          message:
            '"compatibility_flags" must list ["no_nodejs_compat","no_nodejs_compat_v2"]: Node.js compatibility is on by default from the 2026-08-04 compatibility date, and Hollware runs without it; missing ["no_nodejs_compat_v2"]',
        },
      ])
      expect(
        check('apps/x/wrangler.jsonc', '{ "send_metrics": false }').map((v) => v.message),
      ).toEqual([
        '"compatibility_flags" must list ["no_nodejs_compat","no_nodejs_compat_v2"]: Node.js compatibility is on by default from the 2026-08-04 compatibility date, and Hollware runs without it; missing ["no_nodejs_compat","no_nodejs_compat_v2"]',
      ])
    })

    it('reports a config that turns Node.js compatibility back on', () => {
      const text =
        '{ "compatibility_flags": ["no_nodejs_compat", "no_nodejs_compat_v2", "nodejs_compat"], "send_metrics": false }'
      expect(check('apps/x/wrangler.jsonc', text)).toEqual([
        {
          rule: 'wrangler-flags/node-compat',
          file: 'apps/x/wrangler.jsonc',
          message:
            '"compatibility_flags" turns Node.js compatibility on with ["nodejs_compat"]: Hollware runs without it',
        },
      ])
    })

    it('reports a site on a domain that reads Hollware far from its store', () => {
      const head =
        '"compatibility_flags": ["no_nodejs_compat", "no_nodejs_compat_v2"], "send_metrics": false'
      const routes = '"routes": [{ "pattern": "a.example", "custom_domain": true }]'
      const reads = (service: string, more = ', "entrypoint": "Hollware"') =>
        `"services": [{ "binding": "HOLLWARE", "service": "${service}"${more} }]`
      const region = (value: string) => `"placement": { "region": "${value}" }`
      const rules = (text: string) => [
        check('apps/x/wrangler.jsonc', `{ ${head}, ${text} }`).map((violation) => violation.rule),
        check('apps/x/wrangler.jsonc', `{ ${head}, "env": { "demo": { ${text} } } }`).map(
          (violation) => violation.rule,
        ),
      ]
      const far = [['wrangler-flags/placement'], ['wrangler-flags/placement']]
      const near = [[], []]

      expect(rules(`${routes}, ${reads('cms')}`)).toEqual(far)
      expect(rules(`"route": "a.example/*", ${reads('cms', '')}`)).toEqual(far)
      expect(rules(`${routes}, ${reads('cms')}, "placement": { "mode": "smart" }`)).toEqual(far)
      expect(rules(`${routes}, ${reads('cms')}, ${region('')}`)).toEqual(far)
      expect(rules(`${routes}, ${reads('hollware-demo')}, ${region('aws:us-west-2')}`)).toEqual(far)
      expect(
        rules(`${routes}, ${reads('hollware-demo')}, ${region('azure:northcentralus')}`),
      ).toEqual(near)
      expect(rules(`${routes}, ${reads('cms')}, ${region('aws:us-west-2')}`)).toEqual(near)
      expect(rules(reads('cms'))).toEqual(near)
      expect(rules(`"routes": [], ${reads('cms')}`)).toEqual(near)
      expect(rules(`"workers_dev": false, ${reads('cms')}`)).toEqual(near)
      expect(rules(`"workers_dev": true, ${reads('cms')}`)).toEqual(far)
      expect(rules(routes)).toEqual(near)

      const other = '{ "binding": "CMS", "service": "cms", "entrypoint": "Hollware" }'
      const demo = '{ "binding": "HOLLWARE", "service": "hollware-demo" }'
      expect(rules(`${routes}, "services": [${other}]`)).toEqual(far)
      expect(
        rules(`${routes}, "services": [${other}, ${demo}], ${region('aws:us-west-2')}`),
      ).toEqual(far)

      const inherits = (top: string, env: string) =>
        check(
          'apps/x/wrangler.jsonc',
          `{ ${head}, ${top}, "env": { "demo": { ${routes}, ${reads('cms')}${env} } } }`,
        ).map((violation) => violation.rule)
      expect(inherits(region('aws:us-west-2'), '')).toEqual([])
      expect(inherits(region('aws:us-west-2'), ', "placement": { "mode": "smart" }')).toEqual([
        'wrangler-flags/placement',
      ])
      expect(
        check(
          'apps/x/wrangler.jsonc',
          `{ ${head}, ${routes}, "env": { "demo": { ${reads('cms')} } } }`,
        ).map((violation) => violation.rule),
      ).toEqual(['wrangler-flags/placement'])
    })

    it('reports telemetry left on in a config of Hollware, but not in a template', () => {
      const flags = '"compatibility_flags": ["no_nodejs_compat", "no_nodejs_compat_v2"]'
      expect(check('apps/x/wrangler.jsonc', `{ ${flags} }`)).toEqual([
        {
          rule: 'wrangler-flags/send-metrics',
          file: 'apps/x/wrangler.jsonc',
          message:
            '"send_metrics" must be false (sendMetrics: false in the wrangler.config.ts beside a cloudflare.config.ts), so no wrangler command of this repository sends telemetry, found undefined',
        },
      ])
      expect(check('templates/starter/wrangler.jsonc', `{ ${flags} }`)).toEqual([])
    })

    const flags = '"compatibility_flags": ["no_nodejs_compat", "no_nodejs_compat_v2"]'
    const hollwareFlags =
      '"compatibility_flags": ["no_nodejs_compat", "no_nodejs_compat_v2", "global_fetch_strictly_public"]'
    const database = '"d1_databases": [{ "binding": "DB" }]'
    const secret = '"secrets": { "required": ["HOLLWARE_SECRET"] }'
    const db = `${database}, ${secret}`
    const sites =
      '"durable_objects": { "bindings": [{ "name": "SITES", "class_name": "SiteStore" }] }'
    const kv = `"kv_namespaces": [{ "binding": "OAUTH_KV" }], ${sites}`
    const migrations = '"migrations": [{ "tag": "v1", "new_sqlite_classes": ["SiteStore"] }]'
    const cron = '"triggers": { "crons": ["* * * * *"] }'
    const consumer =
      '"queues": { "consumers": [{ "queue": "e", "dead_letter_queue": "e-dlq" }, { "queue": "e-dlq" }] }'
    const worker = (top: string, demo: string) =>
      `{ ${hollwareFlags}, "send_metrics": false, ${migrations}, ${top}, "env": { "demo": { ${demo} } } }`

    it('holds a Worker of Hollware to the OAuth server: the flag, and OAUTH_KV in every environment', () => {
      expect(
        check(
          'apps/x/wrangler.jsonc',
          `{ ${flags}, "send_metrics": false, ${migrations}, ${db}, ${kv}, ${cron}, ${consumer}, "env": { "demo": { ${db}, ${sites}, ${cron}, ${consumer} } } }`,
        ),
      ).toEqual([
        {
          rule: 'wrangler-flags/oauth',
          file: 'apps/x/wrangler.jsonc',
          message:
            '"compatibility_flags" must list "global_fetch_strictly_public": the OAuth server fetches the metadata documents of clients over the public internet only',
        },
        {
          rule: 'wrangler-flags/oauth',
          file: 'apps/x/wrangler.jsonc',
          message:
            'env.demo must bind a KV namespace as "OAUTH_KV": the OAuth server keeps its clients, grants and tokens there',
        },
      ])
      expect(check('examples/x/wrangler.jsonc', `{ ${flags}, "send_metrics": false }`)).toEqual([])
    })

    it('accepts a Worker of Hollware with its cron trigger and dead-letter queue in every environment', () => {
      const all = `${db}, ${kv}, ${cron}, ${consumer}`
      expect(check('apps/x/wrangler.jsonc', worker(all, all))).toEqual([])
    })

    it('reports a Worker of Hollware without a cron trigger, or whose consumer has no dead-letter queue', () => {
      const top = `${db}, ${kv}, ${cron}, ${consumer}`
      const noDeadLetters = '"queues": { "consumers": [{ "queue": "e", "max_retries": 5 }] }'
      expect(check('apps/x/wrangler.jsonc', worker(top, `${db}, ${kv}, ${noDeadLetters}`))).toEqual(
        [
          {
            rule: 'wrangler-flags/events',
            file: 'apps/x/wrangler.jsonc',
            message:
              'env.demo must declare a cron trigger: it publishes the scheduled entries whose time has come',
          },
          {
            rule: 'wrangler-flags/events',
            file: 'apps/x/wrangler.jsonc',
            message:
              'env.demo must consume a queue with a "dead_letter_queue" named <queue>-dlq, and consume that one too: it delivers the publication events, and keeps the ones it gave up on for the admin to send again',
          },
        ],
      )
      expect(
        check(
          'apps/x/wrangler.jsonc',
          `{ ${hollwareFlags}, "send_metrics": false, ${migrations}, ${db}, ${kv}, ${consumer} }`,
        ).map((violation) => violation.message),
      ).toEqual([
        'the top of the config must declare a cron trigger: it publishes the scheduled entries whose time has come',
      ])
    })

    it('holds a deployed Worker of Hollware to declaring its secret in every environment, so its types never read .dev.vars', () => {
      const all = `${kv}, ${cron}, ${consumer}`
      expect(
        check('apps/x/wrangler.jsonc', worker(`${database}, ${all}`, `${db}, ${all}`)),
      ).toEqual([
        {
          rule: 'wrangler-flags/secrets',
          file: 'apps/x/wrangler.jsonc',
          message:
            'the top of the config must declare the secret HOLLWARE_SECRET (bindings.secret() in cloudflare.config.ts, "secrets": { "required": [...] } in a wrangler.jsonc): without it, the generated types read the secrets of a local .dev.vars, and the types of the Worker depend on the machine',
        },
      ])
      const other = '"secrets": { "required": ["OTHER_SECRET"] }'
      expect(
        check(
          'apps/x/wrangler.jsonc',
          worker(`${database}, ${other}, ${all}`, `${db}, ${all}`),
        ).map((violation) => violation.rule),
      ).toEqual(['wrangler-flags/secrets'])
      expect(
        check(
          'apps/x/wrangler.jsonc',
          `{ ${hollwareFlags}, "send_metrics": false, ${migrations}, ${database}, ${all} }`,
        ),
      ).toEqual([])
    })

    it('reports a dead-letter queue nobody consumes, or not named after its queue', () => {
      const top = `${db}, ${kv}, ${cron}`
      const unread = '"queues": { "consumers": [{ "queue": "e", "dead_letter_queue": "e-dlq" }] }'
      const misnamed =
        '"queues": { "consumers": [{ "queue": "e", "dead_letter_queue": "e-dead" }, { "queue": "e-dead" }] }'
      for (const queues of [unread, misnamed]) {
        expect(
          check('apps/x/wrangler.jsonc', worker(`${top}, ${consumer}`, `${top}, ${queues}`)).map(
            (violation) => violation.message,
          ),
        ).toEqual([
          'env.demo must consume a queue with a "dead_letter_queue" named <queue>-dlq, and consume that one too: it delivers the publication events, and keeps the ones it gave up on for the admin to send again',
        ])
      }
    })

    it('excuses a Worker of WORKERS_WITHOUT_EVENTS, and reports the exception once it no longer applies', () => {
      const bare = `{ ${hollwareFlags}, "send_metrics": false, ${migrations}, ${db}, ${kv} }`
      expect(check('tests/x/wrangler.jsonc', bare, ['tests/x/wrangler.jsonc'])).toEqual([])
      const all = `${db}, ${kv}, ${cron}, ${consumer}`
      expect(
        check('tests/x/wrangler.jsonc', worker(all, all), [
          'tests/x/wrangler.jsonc',
          'gone/wrangler.jsonc',
        ]),
      ).toEqual([
        {
          rule: 'wrangler-flags/stale-exception',
          file: 'tests/guards/exceptions.ts',
          message:
            'WORKERS_WITHOUT_EVENTS names tests/x/wrangler.jsonc, which is no Worker of Hollware without its cron trigger or dead-letter queue: remove it',
        },
        {
          rule: 'wrangler-flags/stale-exception',
          file: 'tests/guards/exceptions.ts',
          message:
            'WORKERS_WITHOUT_EVENTS names gone/wrangler.jsonc, which is no Worker of Hollware without its cron trigger or dead-letter queue: remove it',
        },
      ])
    })

    it('holds a Worker of Hollware to SITES, its own SiteStore, in every environment, and to the SQLite migration of the class', () => {
      const all = `${db}, ${kv}, ${cron}, ${consumer}`
      const elsewhere = all.replace(
        '"class_name": "SiteStore"',
        '"class_name": "SiteStore", "script_name": "x"',
      )
      const otherClass = all.replace('"class_name": "SiteStore"', '"class_name": "Other"')
      expect(
        check(
          'apps/x/wrangler.jsonc',
          `{ ${hollwareFlags}, "send_metrics": false, "migrations": [{ "tag": "v1", "new_sqlite_classes": ["Other"] }, { "tag": "v2", "new_classes": ["SiteStore"] }], ${otherClass}, "env": { "demo": { ${elsewhere} } } }`,
        ),
      ).toEqual([
        {
          rule: 'wrangler-flags/sites',
          file: 'apps/x/wrangler.jsonc',
          message:
            'SiteStore must be a Durable Object with SQLite storage (exports.durableObject({ storage: \'sqlite\' }) in cloudflare.config.ts, "new_sqlite_classes" in a wrangler.jsonc): each site keeps its content in a SiteStore',
        },
        {
          rule: 'wrangler-flags/sites',
          file: 'apps/x/wrangler.jsonc',
          message:
            'the top of the config must bind the Durable Object class SiteStore of its own script as "SITES": each site keeps its content in one',
        },
        {
          rule: 'wrangler-flags/sites',
          file: 'apps/x/wrangler.jsonc',
          message:
            'env.demo must bind the Durable Object class SiteStore of its own script as "SITES": each site keeps its content in one',
        },
      ])
    })

    it('accepts what cloudflare.config.ts converts to: SITES bound to the Worker by its name, in each mode, and SiteStore an SQLite export', () => {
      const own = (name: string) =>
        `${db}, "kv_namespaces": [{ "binding": "OAUTH_KV" }], "durable_objects": { "bindings": [{ "name": "SITES", "class_name": "SiteStore", "script_name": "${name}" }] }, ${cron}, ${consumer}`
      const exported =
        '"exports": { "SiteStore": { "type": "durable-object", "storage": "sqlite" } }'
      expect(
        check(
          'apps/x/cloudflare.config.ts',
          `{ ${hollwareFlags}, "name": "x", "send_metrics": false, ${exported}, ${own('x')}, "env": { "demo": { "name": "x-demo", ${own('x-demo')} }, "staging": { ${own('x-staging')} } } }`,
        ),
      ).toEqual([])
      expect(
        check(
          'apps/x/cloudflare.config.ts',
          `{ ${hollwareFlags}, "name": "x", "send_metrics": false, "exports": { "SiteStore": { "type": "durable-object", "storage": "legacy-kv" } }, ${own('x')}, "env": { "demo": { "name": "x-demo", ${own('x')} } } }`,
        ).map((violation) => violation.message),
      ).toEqual([
        'SiteStore must be a Durable Object with SQLite storage (exports.durableObject({ storage: \'sqlite\' }) in cloudflare.config.ts, "new_sqlite_classes" in a wrangler.jsonc): each site keeps its content in a SiteStore',
        'env.demo must bind the Durable Object class SiteStore of its own script as "SITES": each site keeps its content in one',
      ])
    })

    it('reports a file that is not JSONC holding an object', () => {
      expect(check('apps/x/wrangler.jsonc', '[]')).toEqual([
        {
          rule: 'wrangler-flags/invalid',
          file: 'apps/x/wrangler.jsonc',
          message: 'the file is not valid JSONC holding an object',
        },
      ])
    })
  })
})
