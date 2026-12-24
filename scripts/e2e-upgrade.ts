import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { e2eVersion, userEnv } from './e2e-install.ts'
import { OPERATIONS } from '../packages/core/src/index.ts'
import { packAll } from './e2e/pack.ts'
import {
  fail,
  mcp,
  PROJECT_URL,
  publishPost,
  readPublished,
  run,
  startDev,
  step,
} from './e2e/project.ts'
import { startRegistry } from './e2e/registry.ts'
import { starterTemplate, VERSION_PLACEHOLDER } from './sync-starter.ts'

const ROOT = resolve(import.meta.dirname, '..')
const OURS = ['@hollware/core', '@hollware/server', '@hollware/admin', 'hollware']
const STEPPING_STONE = '1.15.0'
const SCHEMA_STONE = '2.2.2'
const UNCONVERTED = 'has wrangler.jsonc but no cloudflare.config.ts'
const UNMOVED =
  'Upgrade to Hollware 1.15.x, run hollware move-site for every site, and only then upgrade.'

function atLeast(version: string, than: string): boolean {
  const parts = (one: string) =>
    (/^(\d+)\.(\d+)\.(\d+)/.exec(one) ?? fail(`${one} is no version`)).slice(1).map(Number)
  const [mine, theirs] = [parts(version), parts(than)]
  const at = mine.findIndex((part, index) => part !== theirs[index])
  return at === -1 || (mine[at] ?? 0) > (theirs[at] ?? 0)
}

type Manifest = {
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
  overrides?: Record<string, string>
}

function newMigrations(from: string, to: string | null): number {
  const list = (ref: string) =>
    execFileSync('git', ['ls-tree', '--name-only', ref, 'packages/server/migrations/'], {
      cwd: ROOT,
      encoding: 'utf8',
    })
      .split('\n')
      .filter((name) => name.endsWith('.sql'))
  const before = new Set(list(`@hollware/server@${from}`))
  return list(to === null ? 'HEAD' : `@hollware/server@${to}`).filter((name) => !before.has(name))
    .length
}

async function migrated(
  hollware: string,
  project: string,
  env: NodeJS.ProcessEnv,
  added: number,
): Promise<void> {
  const printed = await run(hollware, ['migrate', '--local'], project, env)
  process.stdout.write(printed)
  const expected =
    added === 0
      ? /^No pending migrations on the local database/
      : new RegExp(`^Applied ${added} migrations? to the local database`)
  if (!expected.test(printed))
    fail(`migrate should apply ${added} migration(s), and printed: ${printed}`)
}

async function convertConfig(
  hollware: string,
  project: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const named = /"database_id": *"[^"]+"/.test(
    readFileSync(join(project, 'wrangler.jsonc'), 'utf8'),
  )
  const printed = await run(hollware, ['convert-config'], project, env)
  process.stdout.write(printed)
  if (!printed.startsWith('Wrote cloudflare.config.ts from wrangler.jsonc')) {
    fail(`convert-config printed: ${printed}`)
  }
  if (printed.includes('The local database DB keeps its content') === named) {
    fail(
      named
        ? 'convert-config renamed a local database that its database_id already names'
        : 'convert-config did not rename the local database of the project',
    )
  }
}

async function refusalOfMigrate(
  hollware: string,
  project: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  return run(hollware, ['migrate', '--local'], project, env).then(
    (printed) => fail(`migrate of a project with its content in D1 applied: ${printed}`),
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  )
}

async function refusesTheDirectUpgrade(
  project: string,
  version: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const direct = `${project}-direct`
  cpSync(project, direct, {
    recursive: true,
    filter: (path) => !path.split(/[\\/]/).includes('node_modules'),
  })
  upgrade(direct, version)
  await run('npm', ['install'], direct, env)
  const hollware = join(direct, 'node_modules/.bin/hollware')
  const unconverted = await refusalOfMigrate(hollware, direct, env)
  if (!unconverted.includes(UNCONVERTED)) {
    fail(`migrate refused without asking for convert-config: ${unconverted}`)
  }
  await convertConfig(hollware, direct, env)
  await takeTheTools(direct, env)
  const unmoved = await refusalOfMigrate(hollware, direct, env)
  if (!unmoved.includes(UNMOVED)) fail(`migrate refused without telling the way: ${unmoved}`)
  rmSync(direct, { recursive: true, force: true })
}

function writeOldProject(from: string, project: string): void {
  const old = mkdtempSync(join(tmpdir(), 'hollware-e2e-old-'))
  try {
    const archive = execFileSync(
      'git',
      [
        'archive',
        `create-hollware@${from}`,
        'templates/starter',
        'pnpm-workspace.yaml',
        'tsconfig.base.json',
      ],
      { cwd: ROOT },
    )
    execFileSync('tar', ['x'], { cwd: old, input: archive })
    for (const [path, content] of starterTemplate(old)) {
      mkdirSync(dirname(join(project, path)), { recursive: true })
      writeFileSync(
        join(project, path),
        content.replaceAll(`"${VERSION_PLACEHOLDER}"`, `"${from}"`),
      )
    }
  } finally {
    rmSync(old, { recursive: true, force: true })
  }
  if (existsSync(join(project, 'gitignore'))) {
    renameSync(join(project, 'gitignore'), join(project, '.gitignore'))
  }
  const manifest: Manifest = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'))
  manifest.devDependencies['hollware'] = from
  manifest.overrides = { vite: '$vite' }
  writeFileSync(join(project, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
}

function bindSiteStores(project: string): void {
  const config = join(project, 'wrangler.jsonc')
  const text = readFileSync(config, 'utf8')
  if (text.includes('"SiteStore"')) return
  const triggers = '"triggers": { "crons": ["* * * * *"] },'
  if (!text.includes(triggers))
    fail(`the wrangler.jsonc of ${project} has no cron to bind SITES after`)
  writeFileSync(
    config,
    text.replace(
      triggers,
      `${triggers}\n  "durable_objects": { "bindings": [{ "name": "SITES", "class_name": "SiteStore" }] },\n  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["SiteStore"] }],`,
    ),
  )
  const worker = join(project, 'src/worker.ts')
  writeFileSync(
    worker,
    `${readFileSync(worker, 'utf8')}\nexport { SiteStore } from '@hollware/server'\n`,
  )
}

async function waitForTheMove(hollware: string, project: string, env: NodeJS.ProcessEnv) {
  const kept = 'The site "my-site" keeps its content in its SiteStore.'
  for (let attempt = 0; attempt < 30; attempt++) {
    const ran = await fetch(`${PROJECT_URL}/cdn-cgi/handler/scheduled`)
    if (!ran.ok) fail(`the cron of the dev server answered ${ran.status}`)
    const where = await run(hollware, ['move-site', '--site', 'my-site', '--local'], project, env)
    if (where.trim() === kept) return
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  fail('the site did not move to its SiteStore within 30 runs of the cron')
}

const OWN_FILES = ['vite.config.ts', 'vitest.config.ts']

async function takeTheTools(project: string, env: NodeJS.ProcessEnv): Promise<void> {
  const template = starterTemplate(ROOT)
  const starter: Manifest & { scripts: Record<string, string> } = JSON.parse(
    template.get('package.json') ?? fail('the starter has no package.json'),
  )
  const manifest: Manifest & { scripts: Record<string, string> } = JSON.parse(
    readFileSync(join(project, 'package.json'), 'utf8'),
  )
  for (const [name, spec] of Object.entries(starter.devDependencies)) {
    if (spec !== VERSION_PLACEHOLDER && manifest.devDependencies[name] !== spec) {
      fail(`convert-config left ${name} at ${manifest.devDependencies[name]}, not ${spec}`)
    }
  }
  if (manifest.scripts['types'] !== starter.scripts['types']) {
    fail(`convert-config left the script types at ${manifest.scripts['types']}`)
  }
  const types = template.get('src/env.d.ts') ?? fail('the starter has no src/env.d.ts')
  const envTypes = join(project, 'src/env.d.ts')
  const moved = readFileSync(join(project, 'src/worker.ts'), 'utf8').includes('SiteStore')
  if (existsSync(envTypes) !== moved || (moved && readFileSync(envTypes, 'utf8') !== types)) {
    fail('convert-config types SITES in src/env.d.ts only for a Worker that exports SiteStore')
  }
  for (const path of OWN_FILES) {
    writeFileSync(join(project, path), template.get(path) ?? fail(`the starter has no ${path}`))
  }
  rmSync(join(project, 'package-lock.json'), { force: true })
  rmSync(join(project, 'node_modules'), { recursive: true, force: true })
  await run('npm', ['install'], project, env)
}

function upgrade(project: string, version: string): void {
  const manifest: Manifest = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'))
  for (const deps of [manifest.dependencies, manifest.devDependencies]) {
    for (const name of OURS) if (deps[name] !== undefined) deps[name] = version
  }
  writeFileSync(join(project, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const { values } = parseArgs({
    args: argv[0] === '--' ? argv.slice(1) : argv,
    options: { from: { type: 'string', default: '0.3.0' } },
  })
  const from = values.from ?? '0.3.0'
  const work = mkdtempSync(join(tmpdir(), 'hollware-e2e-upgrade-'))
  const version = e2eVersion()
  const project = join(work, 'my-cms')
  let stopDev: (() => void) | undefined
  let close: (() => Promise<void>) | undefined
  try {
    step(`Packing the published packages at ${version}`)
    const registry = await startRegistry(packAll(ROOT, version, join(work, 'tarballs')))
    close = () => registry.close()
    const env = userEnv(registry.url, work)
    const hollware = join(project, 'node_modules/.bin/hollware')

    step(`A project of ${from}, installed from npm`)
    writeOldProject(from, project)
    await run('npm', ['install'], project, env)
    await run(hollware, ['migrate', '--local'], project, env)
    const owner = atLeast(from, '1.1.0') ? ['--owner-email', 'owner@example.com'] : []
    const init = await run(
      hollware,
      ['init', '--site', 'my-site', '--local', ...owner],
      project,
      env,
    )
    const token = /hw_pat_[0-9a-hjkmnp-tv-z]{52}/.exec(init)?.[0] ?? fail('init printed no token')
    stopDev = (await startDev(project, env)).stop
    await publishPost(token, 'published-before-the-upgrade', 'Published before the upgrade')
    stopDev()
    stopDev = undefined

    const moved = atLeast(from, '2.0.0')
    if (!atLeast(from, STEPPING_STONE)) {
      step(`The upgrade straight to ${version} refuses: D1 keeps the content of its site`)
      await refusesTheDirectUpgrade(project, version, env)

      step(`The upgrade to ${STEPPING_STONE}, the release that moves sites`)
      upgrade(project, STEPPING_STONE)
      await run('npm', ['install'], project, env)
      await migrated(hollware, project, env, newMigrations(from, STEPPING_STONE))
    }

    if (!moved) {
      step('Its site moves from D1 to its SiteStore')
      bindSiteStores(project)
      const moving = await run(
        hollware,
        ['move-site', '--site', 'my-site', '--local'],
        project,
        env,
      )
      if (!moving.startsWith('The site "my-site" moves to its SiteStore')) {
        fail(`move-site printed: ${moving}`)
      }
      stopDev = (await startDev(project, env)).stop
      await waitForTheMove(hollware, project, env)
      stopDev()
      stopDev = undefined
    }

    if (!atLeast(from, SCHEMA_STONE)) {
      step(`The upgrade to ${SCHEMA_STONE}, whose SiteStore schema the new release builds on`)
      upgrade(project, SCHEMA_STONE)
      await run('npm', ['install'], project, env)
      await migrated(
        hollware,
        project,
        env,
        newMigrations(atLeast(from, STEPPING_STONE) ? from : STEPPING_STONE, SCHEMA_STONE),
      )
      stopDev = (await startDev(project, env)).stop
      if ((await readPublished(token, 'published-before-the-upgrade')) !== 200) {
        fail(`the post published before the upgrade does not read under ${SCHEMA_STONE}`)
      }
      stopDev()
      stopDev = undefined
    }

    step(`The upgrade to ${version}, with the tools of its starter and cloudflare.config.ts`)
    upgrade(project, version)
    await run('npm', ['install'], project, env)
    await convertConfig(hollware, project, env)
    await takeTheTools(project, env)
    await migrated(
      hollware,
      project,
      env,
      newMigrations(atLeast(from, SCHEMA_STONE) ? from : SCHEMA_STONE, null),
    )
    stopDev = (await startDev(project, env)).stop

    step('What the old release made still works')
    const listed = await mcp(token, 'tools/list', {})
    const held = atLeast(from, '1.5.0')
      ? OPERATIONS
      : OPERATIONS.filter((spec) => !spec.scopes.some((scope) => scope === 'site:owner'))
    const names = Array.isArray(listed['tools'])
      ? listed['tools'].map((tool: { name?: unknown }) => String(tool.name)).toSorted()
      : []
    const expected = held.map((spec) => spec.name).toSorted()
    if (names.join() !== expected.join()) {
      fail(`the old token listed ${names.join(', ')} instead of ${expected.join(', ')}`)
    }
    if ((await readPublished(token, 'published-before-the-upgrade')) !== 200) {
      fail('the post published before the upgrade does not read as published')
    }

    step('And what the new release adds works on it')
    const made = await run(
      hollware,
      ['token', 'create', '--read', '--label', 'e2e', '--local'],
      project,
      env,
    )
    const reader =
      /hw_read_[0-9a-hjkmnp-tv-z]{52}/.exec(made)?.[0] ??
      fail('token create --read printed no token')
    if ((await readPublished(reader, 'published-before-the-upgrade')) !== 200) {
      fail('a read token does not read the post published before the upgrade')
    }
    await publishPost(token, 'published-after-the-upgrade', 'Published after the upgrade')

    step(`The upgrade from ${from} works.`)
  } finally {
    stopDev?.()
    await close?.()
    rmSync(work, { recursive: true, force: true })
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `\ne2e-upgrade failed: ${error instanceof Error ? error.message : String(error)}\n`,
  )
  process.exitCode = 1
})
