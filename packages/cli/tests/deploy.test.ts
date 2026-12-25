import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

import {
  buildsWithVite,
  customDomainOf,
  deadLetterQueuesOf,
  holdsOneWorker,
  withCustomDomain,
  withPublicUrl,
  workersDevUrlOf,
} from '../src/commands/deploy.ts'
import type { Io, RunWrangler } from '../src/index.ts'
import { d1, failed, fakeWrangler, ok, type FakeWrangler } from './support/fake-wrangler.ts'
import { run } from './support/io.ts'
import { tempDirs } from './support/project.ts'

const temp = tempDirs()

function config(url: string, domain?: string): string {
  return `import { bindings, defineConfig } from 'cf/config'

export default defineConfig({
  worker: {
    name: 'my-hollware',
${domain === undefined ? '' : `    domains: ['${domain}'],\n`}    compatibilityDate: '2026-10-06',
    env: {
      // The only Host and Origin the Worker answers.
      HOLLWARE_PUBLIC_URL: bindings.text('${url}'),
      OAUTH_KV: bindings.kv(),
      DB: bindings.d1({ name: 'my-hollware' }),
    },
  },
})
`
}

const DEPLOYED = [
  'Uploaded my-hollware (4.12 sec)',
  'Deployed my-hollware triggers (1.02 sec)',
  '  \u001B[36mhttps://my-hollware.ada.workers.dev\u001B[39m',
  '  schedule: * * * * *',
].join('\n')
const LIST_ALL_PENDING =
  'Migrations to be applied:\n┌───────────────┐\n│ Name          │\n├───────────────┤\n│ 0000_init.sql │\n└───────────────┘\n'
const APPLIED = '🚣 10 commands executed successfully.\n'
const NO_SECRETS = '[]'
const HAS_MASTER = '[{"name":"HOLLWARE_SECRET","type":"secret_text"}]'
const NONE_PENDING = '✅ No migrations to apply!'
const BUILT = ok('✓ built in 98ms')

function tools(fake: FakeWrangler): Pick<Io, 'wrangler' | 'cf' | 'vp'> {
  const prefixed =
    (name: string): RunWrangler =>
    (args) =>
      fake.run([name, ...args])
  return { wrangler: fake.run, cf: prefixed('cf'), vp: prefixed('vp') }
}

function project(files: Record<string, string>) {
  return temp.make({ 'vite.config.ts': 'export default {}\n', ...files })
}

function setup(fake: FakeWrangler, url: string, overrides: Partial<Io> = {}) {
  const cwd = project({ 'cloudflare.config.ts': config(url) })
  const scratch = temp.make({})
  return {
    cwd,
    scratch,
    config: () => readFileSync(join(cwd, 'cloudflare.config.ts'), 'utf8'),
    run: (argv: string[]) =>
      run(argv, { cwd, ...tools(fake), tempDir: () => scratch, ...overrides }),
  }
}

describe('hollware deploy', () => {
  it('builds, deploys with cf, sets the workers.dev URL, deploys again and migrates', async () => {
    const fake = fakeWrangler(
      BUILT,
      { code: 0, stdout: '', stderr: DEPLOYED },
      BUILT,
      { code: 0, stdout: '', stderr: DEPLOYED },
      ok(NO_SECRETS),
      ok('✨ Success! Uploaded 1 secret.'),
      ok(LIST_ALL_PENDING),
      ok(APPLIED),
      d1([]),
    )
    const deploy = setup(fake, 'http://localhost:5199')

    const { code, out, err } = await deploy.run(['deploy'])

    expect(err).toEqual([])
    expect(code).toBe(0)
    expect(fake.calls.map((call) => call.args)).toEqual([
      ['vp', 'build'],
      ['cf', 'deploy', '--prebuilt'],
      ['vp', 'build'],
      ['cf', 'deploy', '--prebuilt'],
      ['secret', 'list'],
      ['secret', 'bulk', join(deploy.scratch, 'secrets.json')],
      ['d1', 'migrations', 'list', 'DB', '--remote'],
      ['d1', 'migrations', 'apply', 'DB', '--remote'],
      [
        'd1',
        'execute',
        'DB',
        '--remote',
        '--json',
        '--command',
        "SELECT user_id AS id, site_id AS site FROM members WHERE role = 'owner' ORDER BY created_at, user_id",
      ],
    ])
    expect(deploy.config()).toBe(config('https://my-hollware.ada.workers.dev'))
    expect(out).toEqual([
      'Deploying with cf ...',
      'Set HOLLWARE_PUBLIC_URL to https://my-hollware.ada.workers.dev in cloudflare.config.ts. Deploying again with it ...',
      'Made HOLLWARE_SECRET, which seals the secrets Hollware makes, such as those of webhooks.',
      'Applied 1 migration to the remote database "DB":\n  0000_init.sql',
      [
        'Hollware is live at https://my-hollware.ada.workers.dev.',
        '',
        '  MCP    https://my-hollware.ada.workers.dev/mcp',
        '  Admin  https://my-hollware.ada.workers.dev/admin/',
        '',
        'Commit cloudflare.config.ts: it holds the public URL of the Worker.',
        '',
        'Next: create your site and its owner in the remote database. It prints a token for your',
        'agents and a link to set up your passkey; shape the site in the admin afterwards:',
        '  hollware init --site <key> --remote',
      ].join('\n'),
    ])
  })

  it('hands wrangler the master secret in a file only its owner reads, then deletes it', async () => {
    let handed: { content: string; mode: number } | undefined
    const fake = fakeWrangler(
      BUILT,
      ok(DEPLOYED),
      BUILT,
      ok(DEPLOYED),
      ok(NO_SECRETS),
      (call) => {
        const file = call.args[2] ?? ''
        handed = { content: readFileSync(file, 'utf8'), mode: statSync(file).mode & 0o777 }
        return ok('✨ Success! Uploaded 1 secret.')
      },
      ok(LIST_ALL_PENDING),
      ok(APPLIED),
      d1([]),
    )
    const deploy = setup(fake, 'http://localhost:5199')

    const { code } = await deploy.run(['deploy'])

    expect(code).toBe(0)
    expect(handed).toEqual({
      content: JSON.stringify({ HOLLWARE_SECRET: '01'.repeat(32) }),
      mode: 0o600,
    })
    expect(existsSync(join(deploy.scratch, 'secrets.json'))).toBe(false)
  })

  it('keeps a public URL that is not localhost, and deploys once', async () => {
    const fake = fakeWrangler(
      ok(NONE_PENDING),
      ok(NONE_PENDING),
      BUILT,
      ok(DEPLOYED),
      ok(HAS_MASTER),
      d1([{ id: 'usr_1', site: 'blog' }]),
    )
    const deploy = setup(fake, 'https://my-hollware.ada.workers.dev')

    const { code, out } = await deploy.run(['deploy'])

    expect(code).toBe(0)
    expect(fake.calls.map((call) => call.args[0])).toEqual(['d1', 'd1', 'vp', 'cf', 'secret', 'd1'])
    expect(deploy.config()).toBe(config('https://my-hollware.ada.workers.dev'))
    expect(out.at(-1)).toBe(
      [
        'Hollware is live at https://my-hollware.ada.workers.dev.',
        '',
        '  MCP    https://my-hollware.ada.workers.dev/mcp',
        '  Admin  https://my-hollware.ada.workers.dev/admin/',
        '',
        'Commit cloudflare.config.ts: it holds the public URL of the Worker.',
      ].join('\n'),
    )
  })

  it('migrates a database it deployed before, before the new Worker', async () => {
    const fake = fakeWrangler(
      ok(LIST_ALL_PENDING),
      ok(LIST_ALL_PENDING),
      ok(APPLIED),
      BUILT,
      ok(DEPLOYED),
      ok(HAS_MASTER),
      d1([{ id: 'usr_1' }]),
    )
    const deploy = setup(fake, 'https://cms.example.com')
    writeFileSync(
      join(deploy.cwd, 'cloudflare.config.ts'),
      config('https://cms.example.com', 'cms.example.com'),
    )

    const { code, out } = await deploy.run(['deploy'])

    expect(code).toBe(0)
    expect(fake.calls.map((call) => call.args.slice(0, 3))).toEqual([
      ['d1', 'migrations', 'list'],
      ['d1', 'migrations', 'list'],
      ['d1', 'migrations', 'apply'],
      ['vp', 'build'],
      ['cf', 'deploy', '--prebuilt'],
      ['secret', 'list'],
      ['d1', 'execute', 'DB'],
    ])
    expect(out.slice(0, 2)).toEqual([
      'Applied 1 migration to the remote database "DB":\n  0000_init.sql',
      'Deploying with cf ...',
    ])
  })

  it('migrates after the deploy when wrangler finds no database yet', async () => {
    const fake = fakeWrangler(
      failed("✘ [ERROR] Couldn't find a D1 DB with the name or binding 'DB'.\n"),
      BUILT,
      ok(DEPLOYED),
      ok(HAS_MASTER),
      ok(LIST_ALL_PENDING),
      ok(APPLIED),
      d1([]),
    )
    const deploy = setup(fake, 'https://my-hollware.ada.workers.dev')

    const { code } = await deploy.run(['deploy'])

    expect(code).toBe(0)
    expect(fake.calls.map((call) => call.args.slice(0, 3))).toEqual([
      ['d1', 'migrations', 'list'],
      ['vp', 'build'],
      ['cf', 'deploy', '--prebuilt'],
      ['secret', 'list'],
      ['d1', 'migrations', 'list'],
      ['d1', 'migrations', 'apply'],
      ['d1', 'execute', 'DB'],
    ])
  })

  it('serves a domain of its own from --url, as its origin, with one deploy', async () => {
    const fake = fakeWrangler(BUILT, ok(DEPLOYED), ok(HAS_MASTER), ok(NONE_PENDING), d1([]))
    const deploy = setup(fake, 'http://localhost:5199')

    const { code, out } = await deploy.run(['deploy', '--url', 'https://cms.example.com/admin/'])

    expect(code).toBe(0)
    expect(fake.calls.map((call) => call.args[0])).toEqual(['vp', 'cf', 'secret', 'd1', 'd1'])
    expect(deploy.config()).toBe(config('https://cms.example.com', 'cms.example.com'))
    expect(out[0]).toBe(
      'Serving the Worker at cms.example.com: set HOLLWARE_PUBLIC_URL and its domain in cloudflare.config.ts.',
    )
  })

  it('builds and reads the config in the mode --mode names', async () => {
    const fake = fakeWrangler(
      ok(NONE_PENDING),
      ok(NONE_PENDING),
      BUILT,
      ok(DEPLOYED),
      ok(HAS_MASTER),
      d1([{ id: 'usr_1' }]),
    )
    const cwd = project({
      'cloudflare.config.ts': config('http://localhost:5199')
        .replace(
          "bindings.text('http://localhost:5199')",
          "bindings.text(mode === 'staging' ? 'https://staging.example.workers.dev' : 'http://localhost:5199')",
        )
        .replace('defineConfig({\n', 'defineConfig(({ mode }) => ({\n')
        .replace(/\}\)\n$/, '}))\n'),
    })

    const { code } = await run(['--mode', 'staging', 'deploy'], { cwd, ...tools(fake) })

    expect(code).toBe(0)
    expect(fake.calls.slice(2, 4).map((call) => call.args)).toEqual([
      ['vp', 'build', '--mode', 'staging'],
      ['cf', 'deploy', '--prebuilt'],
    ])
  })

  const modes = (
    staging: string,
    prod: string,
  ) => `import { bindings, defineConfig } from 'cf/config'

export default defineConfig(({ mode }) => {
  if (mode === 'staging') {
    return {
      worker: {
        name: 'cms-staging',
        compatibilityDate: '2026-10-06',
        env: { HOLLWARE_PUBLIC_URL: bindings.text('${staging}'), DB: bindings.d1({ name: 'a' }) },
      },
    }
  }
  return {
    worker: {
      name: 'cms',
      compatibilityDate: '2026-10-06',
      env: { HOLLWARE_PUBLIC_URL: bindings.text('${prod}'), DB: bindings.d1({ name: 'b' }) },
    },
  }
})
`

  it.each([
    ['a URL for each mode', modes('http://localhost:5199', 'https://cms.example.com')],
    [
      'a URL for another mode alone',
      modes('x', 'http://localhost:5199').replace("HOLLWARE_PUBLIC_URL: bindings.text('x'), ", ''),
    ],
    ['one worker', config('http://localhost:5199')],
  ])(
    'uploads and writes nothing for a mode without its public URL, in a config with %s',
    async (_, text) => {
      const fake = fakeWrangler()
      const cwd = project({ 'cloudflare.config.ts': text })
      const deployed = (...options: string[]) =>
        run(['--mode', 'staging', 'deploy', ...options], { cwd, ...tools(fake) })
      const reason = (url: string) => [
        `hollware deploy: nothing was deployed. hollware deploy writes the public URL only in a cloudflare.config.ts that exports one object, and never with --mode: set HOLLWARE_PUBLIC_URL: bindings.text('${url}') in the worker of the mode staging, then deploy again.`,
      ]

      const first = await deployed()
      const second = await deployed('--url', 'https://cms-staging.ada.workers.dev')

      expect([first.code, second.code]).toEqual([1, 1])
      expect(first.err).toEqual(reason('https://<worker>.<subdomain>.workers.dev'))
      expect(second.err).toEqual(reason('https://cms-staging.ada.workers.dev'))
      expect(fake.calls).toEqual([])
      expect(readFileSync(join(cwd, 'cloudflare.config.ts'), 'utf8')).toBe(text)
    },
  )

  it('writes nothing in a config of several modes deployed without --mode', async () => {
    const fake = fakeWrangler()
    const text = modes('https://staging.example.com', 'http://localhost:5199')
    const cwd = project({ 'cloudflare.config.ts': text })

    const { code, err } = await run(['deploy'], { cwd, ...tools(fake) })

    expect(code).toBe(1)
    expect(err[0]).toContain('in the worker of this deployment, then deploy again.')
    expect(fake.calls).toEqual([])
    expect(readFileSync(join(cwd, 'cloudflare.config.ts'), 'utf8')).toBe(text)
  })

  it('leaves the domain of a mode to its owner, and names it until that mode serves it', async () => {
    const answers = () =>
      fakeWrangler(
        ok(NONE_PENDING),
        ok(NONE_PENDING),
        BUILT,
        ok(DEPLOYED),
        ok(HAS_MASTER),
        d1([{ id: 'usr_1' }]),
      )
    const text = modes('https://staging.example.com', 'https://cms.example.com')
    const served = text.replace(
      "      name: 'cms',\n",
      "      name: 'cms',\n      domains: ['cms.example.com'],\n",
    )
    const deployed = async (mode: string, config: string) => {
      const cwd = project({ 'cloudflare.config.ts': config })
      const { code, out } = await run(['--mode', mode, 'deploy'], { cwd, ...tools(answers()) })
      expect(readFileSync(join(cwd, 'cloudflare.config.ts'), 'utf8')).toBe(config)
      return [code, out.filter((line) => line.includes('writes no domain'))]
    }
    const missing = (host: string) =>
      `hollware deploy writes no domain here, as cloudflare.config.ts does not export one object or --mode is set: add domains: ['${host}'] to the worker of this deployment, unless something else serves ${host}.`

    expect(await deployed('production', text)).toEqual([0, [missing('cms.example.com')]])
    expect(await deployed('production', served)).toEqual([0, []])
    expect(await deployed('staging', served)).toEqual([0, [missing('staging.example.com')]])
    const other = served.replace(
      "        name: 'cms-staging',\n",
      "        name: 'cms-staging',\n        domains: ['other.example.com'],\n",
    )
    expect(await deployed('staging', other)).toEqual([0, [missing('staging.example.com')]])
  })

  it('writes a workers.dev URL from --url before its only deploy', async () => {
    const fake = fakeWrangler(BUILT, ok(DEPLOYED), ok(HAS_MASTER), ok(NONE_PENDING), d1([]))
    const deploy = setup(fake, 'http://localhost:5199')

    const { code, out } = await deploy.run(['deploy', '--url', 'https://cms.ada.workers.dev'])

    expect(code).toBe(0)
    expect(fake.calls.map((call) => call.args[0])).toEqual(['vp', 'cf', 'secret', 'd1', 'd1'])
    expect(deploy.config()).toBe(config('https://cms.ada.workers.dev'))
    expect(out[0]).toBe(
      'Set HOLLWARE_PUBLIC_URL to https://cms.ada.workers.dev in cloudflare.config.ts.',
    )
  })

  it('leaves domains of its own as they are, and says which domain is missing', async () => {
    const fake = fakeWrangler(
      ok(NONE_PENDING),
      ok(NONE_PENDING),
      BUILT,
      ok(DEPLOYED),
      ok(HAS_MASTER),
      d1([{ id: 'usr_1' }]),
    )
    const deploy = setup(fake, 'https://cms.example.com')
    const own = config('https://cms.example.com', 'example.com')
    writeFileSync(join(deploy.cwd, 'cloudflare.config.ts'), own)

    const { code, out } = await deploy.run(['deploy'])

    expect(code).toBe(0)
    expect(deploy.config()).toBe(own)
    expect(out[0]).toBe(
      "cloudflare.config.ts has domains of its own and none for cms.example.com: add 'cms.example.com' to them.",
    )
  })

  it('says nothing of a domain the config lists already', async () => {
    const fake = fakeWrangler(
      ok(NONE_PENDING),
      ok(NONE_PENDING),
      BUILT,
      ok(DEPLOYED),
      ok(HAS_MASTER),
      d1([{ id: 'usr_1' }]),
    )
    const deploy = setup(fake, 'https://cms.example.com')
    writeFileSync(
      join(deploy.cwd, 'cloudflare.config.ts'),
      config('https://cms.example.com', 'cms.example.com').replace(
        "['cms.example.com']",
        '["cms.example.com"]',
      ),
    )

    const { code, out } = await deploy.run(['deploy'])

    expect(code).toBe(0)
    expect(out.slice(0, 2)).toEqual([
      'No pending migrations on the remote database "DB".',
      'Deploying with cf ...',
    ])
  })

  it('creates a dead-letter queue that does not exist yet, before the deploy, and leaves one that does', async () => {
    const migrated = [ok(NONE_PENDING), ok(NONE_PENDING)]
    const fake = fakeWrangler(
      ...migrated,
      failed('Queue "my-hollware-events-dlq" does not exist.'),
      ok('Created queue my-hollware-events-dlq.'),
      BUILT,
      ok(DEPLOYED),
      ok(HAS_MASTER),
      d1([]),
    )
    const cwd = project({
      'cloudflare.config.ts': config('https://my-hollware.ada.workers.dev')
        .replace(
          "import { bindings, defineConfig } from 'cf/config'",
          "import { bindings, defineConfig, triggers } from 'cf/config'",
        )
        .replace(
          "    compatibilityDate: '2026-10-06',\n",
          `    compatibilityDate: '2026-10-06',
    triggers: [
      triggers.queue({ name: 'my-hollware-events', maxRetries: 5, deadLetterQueue: 'my-hollware-events-dlq' }),
      triggers.queue({ name: 'my-hollware-events-dlq' }),
    ],
`,
        ),
    })
    const again = fakeWrangler(
      ...migrated,
      ok('my-hollware-events-dlq'),
      BUILT,
      ok(DEPLOYED),
      ok(HAS_MASTER),
      d1([]),
    )

    const first = await run(['deploy'], { cwd, ...tools(fake), tempDir: () => cwd })
    const second = await run(['deploy'], { cwd, ...tools(again), tempDir: () => cwd })

    expect(first.code).toBe(0)
    expect(fake.calls.slice(2, 6).map((call) => call.args)).toEqual([
      ['queues', 'info', 'my-hollware-events-dlq'],
      ['queues', 'create', 'my-hollware-events-dlq'],
      ['vp', 'build'],
      ['cf', 'deploy', '--prebuilt'],
    ])
    expect(first.out).toContain(
      'Created the queue my-hollware-events-dlq, where the events that failed every retry wait.',
    )
    expect(second.code).toBe(0)
    expect(again.calls.slice(2, 4).map((call) => call.args)).toEqual([
      ['queues', 'info', 'my-hollware-events-dlq'],
      ['vp', 'build'],
    ])
  })

  it('reads the dead-letter queues of the consumers, and nothing else', () => {
    expect(
      deadLetterQueuesOf({
        queues: {
          producers: [{ queue: 'a' }],
          consumers: [
            { queue: 'a', dead_letter_queue: 'a-dlq' },
            { queue: 'a-dlq' },
            { queue: 'b', dead_letter_queue: '' },
          ],
        },
      }),
    ).toEqual(['a-dlq'])
    expect([
      deadLetterQueuesOf({}),
      deadLetterQueuesOf(null),
      deadLetterQueuesOf({ queues: { consumers: 'x' } }),
    ]).toEqual([[], [], []])
  })

  it('stops when cf cannot deploy, and migrates nothing', async () => {
    const fake = fakeWrangler(
      BUILT,
      failed(
        'Uploading ...\n{"error":{"kind":"authentication","message":"Not logged in: run cf auth login."}}\n',
      ),
    )
    const deploy = setup(fake, 'http://localhost:5199')

    const { code, err } = await deploy.run(['deploy'])

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware deploy: cf could not deploy: Not logged in: run cf auth login. Are cf and wrangler logged in ("cf auth login", "wrangler login"), or is CLOUDFLARE_API_TOKEN set?',
    ])
    expect(fake.calls).toHaveLength(2)
  })

  it('says the whole reason, and nothing of logging in when that is not it', async () => {
    const fake = fakeWrangler(
      BUILT,
      failed(
        '{"error":{"kind":"command","message":"No Build Output was found.\\nBuild first."}}\n',
      ),
    )
    const deploy = setup(fake, 'http://localhost:5199')

    const { code, err } = await deploy.run(['deploy'])

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware deploy: cf could not deploy: No Build Output was found. Build first.',
    ])
  })

  it('stops when it can tell no public URL', async () => {
    const fake = fakeWrangler(BUILT, ok('Uploaded my-hollware (4.12 sec)'))
    const deploy = setup(fake, 'http://localhost:5199')

    const { code, err } = await deploy.run(['deploy'])

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware deploy: cf deployed the Worker but printed no workers.dev URL. Run "hollware deploy --url <the public URL of the Worker>".',
    ])
    expect(deploy.config()).toBe(config('http://localhost:5199'))
  })

  it('needs cloudflare.config.ts, and says how to convert a wrangler.jsonc', async () => {
    const cwd = temp.make({ 'wrangler.jsonc': '{ "name": "x" }', 'vite.config.ts': '' })

    const { code, err } = await run(['deploy'], { cwd, ...tools(fakeWrangler()) })

    expect(code).toBe(1)
    expect(err).toEqual([
      `hollware deploy: ${cwd} has wrangler.jsonc but no cloudflare.config.ts: Hollware 3 reads cloudflare.config.ts, as @cloudflare/vite-plugin 2 does. Run "hollware convert-config" to convert it.`,
    ])
  })

  it('deploys only the build of a Vite project', async () => {
    const fake = fakeWrangler(ok(NONE_PENDING), ok(NONE_PENDING))
    const cwd = temp.make({
      'cloudflare.config.ts': config('https://cms.example.com', 'cms.example.com'),
    })

    const { code, err } = await run(['deploy'], { cwd, ...tools(fake) })

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware deploy: the project has no vite.config.ts to build it with vp: from 3.0 on, hollware deploy uploads only the build of @cloudflare/vite-plugin. Add the vite.config.ts of a new project (npm create hollware).',
    ])
  })
})

describe('the helpers of deploy', () => {
  it('reads the workers.dev URL among the colors, and no other host', () => {
    expect(workersDevUrlOf(DEPLOYED)).toBe('https://my-hollware.ada.workers.dev')
    expect(workersDevUrlOf('https://my-hollware.ada.workers.dev.evil.example/')).toBe(undefined)
    expect(workersDevUrlOf('Uploaded my-hollware')).toBe(undefined)
  })

  it('changes the one value of the public URL, and refuses a config without it or with several', () => {
    expect(withPublicUrl(config('http://localhost:5199'), 'https://a.example')).toBe(
      config('https://a.example'),
    )
    expect(
      withPublicUrl(
        'HOLLWARE_PUBLIC_URL: bindings.text( "http://localhost:5199" ),',
        "https://it's.example",
      ),
    ).toBe("HOLLWARE_PUBLIC_URL: bindings.text( 'https://it\\'s.example' ),")
    expect(() => withPublicUrl("worker: { name: 'x' }", 'https://a.example')).toThrow(
      "cloudflare.config.ts has no HOLLWARE_PUBLIC_URL: bindings.text('<url>') in the env of its worker.",
    )
    expect(() =>
      withPublicUrl(
        "HOLLWARE_PUBLIC_URL: bindings.text('a'), HOLLWARE_PUBLIC_URL: bindings.text('b')",
        'https://a.example',
      ),
    ).toThrow('cloudflare.config.ts sets HOLLWARE_PUBLIC_URL 2 times')
  })

  it('tells a domain of its own from this machine and workers.dev', () => {
    expect(
      [
        'https://cms.example.com',
        'https://example.com',
        'https://my-hollware.ada.workers.dev',
        'https://workers.dev',
        'https://notworkers.dev',
        'http://localhost:5199',
        'http://127.0.0.1:5199',
      ].map((url) => customDomainOf(url)),
    ).toEqual([
      'cms.example.com',
      'example.com',
      undefined,
      undefined,
      'notworkers.dev',
      undefined,
      undefined,
    ])
  })

  it('adds the domain once, after the name of the worker, and refuses a config whose name it cannot find', () => {
    const routed = withCustomDomain(config('https://cms.example.com'), 'cms.example.com')
    expect(routed).toBe(config('https://cms.example.com', 'cms.example.com'))
    expect(withCustomDomain(routed, 'other.example.com')).toBe(routed)
    expect(() => withCustomDomain("worker: { name: 'x' }", 'cms.example.com')).toThrow(
      "cloudflare.config.ts names no worker on a line of its own. Add domains: ['cms.example.com'] to its worker.",
    )
  })

  it('tells a config of one worker, which it may edit, from one that is read by mode', () => {
    expect(
      [
        config('https://a.example'),
        'export default {\n  worker: {} }',
        'export default defineConfig(({ mode }) => ({}))',
        'export default defineConfig(function ({ mode }) { return {} })',
        'export default defineConfig((context) => { const { mode } = context; return {} })',
        'export default defineConfig(byMode)',
        '// export default defineConfig({ worker })\nexport default defineConfig(byMode)',
        '/*\n export default {}\n*/\nexport default defineConfig(byMode)',
        "const url = 'https://a.example'; export default { worker: {} }",
        "const route = 'a.example/*'\nexport default defineConfig({ ignore: ['**/*.map'] })",
        "const cdn = '//cdn.example'; export default { worker: {} }",
      ].map(holdsOneWorker),
    ).toEqual([true, true, false, false, false, false, false, false, true, true, true])
  })

  it('builds only a project with a Vite config', () => {
    expect(buildsWithVite(temp.make({ 'vite.config.ts': '' }))).toBe(true)
    expect(buildsWithVite(temp.make({ 'vite.config.mjs': '' }))).toBe(true)
    expect(buildsWithVite(temp.make({ 'cloudflare.config.ts': '' }))).toBe(false)
  })
})

describe('hollware deploy, in a project that builds with Vite', () => {
  it('builds before each deploy, so the Build Output never holds an older Worker', async () => {
    const fake = fakeWrangler(
      BUILT,
      ok(DEPLOYED),
      BUILT,
      ok(DEPLOYED),
      ok(HAS_MASTER),
      ok(LIST_ALL_PENDING),
      ok(APPLIED),
      d1([{ id: 'usr_1', site: 'blog' }]),
    )
    const deploy = setup(fake, 'http://localhost:5199')

    const { code, err } = await deploy.run(['deploy'])

    expect(err).toEqual([])
    expect(code).toBe(0)
    expect(fake.calls.slice(0, 4).map((call) => call.args.join(' '))).toEqual([
      'vp build',
      'cf deploy --prebuilt',
      'vp build',
      'cf deploy --prebuilt',
    ])
  })

  it('deploys nothing when the build fails', async () => {
    const fake = fakeWrangler(
      ok(NONE_PENDING),
      ok(NONE_PENDING),
      failed('✘ [ERROR] Could not resolve "./src/worker.ts"'),
    )
    const deploy = setup(fake, 'https://cms.example.com')
    writeFileSync(
      join(deploy.cwd, 'cloudflare.config.ts'),
      config('https://cms.example.com', 'cms.example.com'),
    )

    const { code, err } = await deploy.run(['deploy'])

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware deploy: vp could not build the Worker: Could not resolve "./src/worker.ts"',
    ])
    expect(fake.calls.map((call) => call.args[0])).toEqual(['d1', 'd1', 'vp'])
  })
})
