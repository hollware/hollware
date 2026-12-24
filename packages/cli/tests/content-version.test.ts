import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { run } from './support/io.ts'
import { tempDirs } from './support/project.ts'
import { startStub, type StubOptions, type StubServer } from './support/stub-hollware.ts'

const TOKEN = `hw_pat_${'a'.repeat(52)}`
const TO_TOKEN = `hw_pat_${'b'.repeat(52)}`

const temp = tempDirs()
const stubs: StubServer[] = []

afterEach(async () => {
  for (const stub of stubs.splice(0)) await stub.close()
})

const ONE = '---\ntitle: Install\n---\n\nRun the 1.x installer.\n'
const TWO = '---\ntitle: Install\n---\n\nRun the 2.x installer.\n'
const EDITED = '---\ntitle: Install\n---\n\nRun the 1.x installer, then restart.\n'
const NEW = '---\ntitle: Upgrade\n---\n\nUpgrade from 0.x.\n'

const id = (n: number): string => `ent_${String(n).padStart(26, '0')}`

const DOCS: StubOptions['versions'] = {
  docs: { versions: ['1.x', '2.x'], aliases: { stable: '1.x', latest: '2.x' } },
}

async function site(options: Partial<StubOptions> = {}): Promise<StubServer> {
  const stub = await startStub({
    token: TOKEN,
    site: { key: 'acme', locales: ['en'], collections: ['docs'] },
    versions: DOCS,
    ...options,
  })
  stubs.push(stub)
  stub.entries.set('docs@1.x/en/install', {
    id: id(901),
    collection: 'docs',
    contentVersion: '1.x',
    locale: 'en',
    slug: 'install',
    version: 1,
    revisions: [ONE],
    published: 0,
  })
  stub.entries.set('docs@2.x/en/install', {
    id: id(902),
    collection: 'docs',
    contentVersion: '2.x',
    locale: 'en',
    slug: 'install',
    version: 1,
    revisions: [TWO],
    published: 0,
  })
  return stub
}

function stdin(cwd: string) {
  return { cwd, readStdin: () => Promise.resolve(`${TOKEN}\n`) }
}

function exportOf(stub: StubServer, base: string, args: string[] = []) {
  return run(['export', 'out', '--url', stub.url, ...args], stdin(base))
}

function importOf(dir: string, url: string, args: string[] = []) {
  return run(['import', dir, '--url', url, ...args], stdin(dir))
}

describe('hollware export --content-version', () => {
  it('refuses a collection with versions when no version is named, listing them, and writes nothing', async () => {
    const stub = await site()
    const base = temp.make()

    const { code, err } = await exportOf(stub, base)

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware export: the collection docs has versions, 1.x (stable), 2.x (latest): name one with --content-version <key>, and its collection alone with --collection. Nothing was written.',
    ])
    expect(existsSync(join(base, 'out'))).toBe(false)
  })

  it('reads the version an alias names, and records its key and collection in _export.json', async () => {
    const stub = await site()
    const base = temp.make()

    const { code } = await exportOf(stub, base, ['--content-version', 'latest'])

    expect(code).toBe(0)
    expect(readFileSync(join(base, 'out/docs/en/install.md'), 'utf8')).toBe(TWO)
    const manifest = JSON.parse(readFileSync(join(base, 'out/_export.json'), 'utf8'))
    expect(manifest.contentVersion).toEqual({ collection: 'docs', key: '2.x' })
    expect(Object.keys(manifest.entries)).toEqual(['docs/en/install.md'])
    expect(manifest.entries['docs/en/install.md'].id).toBe(id(902))
  })

  it('refuses the flag for a collection without versions', async () => {
    const stub = await site({ versions: {} })
    const base = temp.make()

    const { code, err } = await exportOf(stub, base, ['--content-version', '1.x'])

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware export: --content-version is for a collection with versions, and docs has none: leave it out. Nothing was written.',
    ])
  })

  it('refuses the flag over several collections, one of them with versions', async () => {
    const stub = await site({
      site: { key: 'acme', locales: ['en'], collections: ['blog', 'docs'] },
    })
    const base = temp.make()

    const { code, err } = await exportOf(stub, base, ['--content-version', '1.x'])

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware export: --content-version names a version of one collection: give that one alone, --collection docs. Nothing was written.',
    ])
  })
})

describe('hollware import writes to the version of the export', () => {
  async function exported(stub: StubServer, version: string): Promise<string> {
    const base = temp.make()
    const done = await exportOf(stub, base, ['--content-version', version])
    expect(done.code).toBe(0)
    return join(base, 'out')
  }

  it('writes an edited file and a new one to 1.x, and leaves 2.x as it was', async () => {
    const stub = await site()
    const dir = await exported(stub, '1.x')
    writeFileSync(join(dir, 'docs/en/install.md'), EDITED)
    writeFileSync(join(dir, 'docs/en/upgrade.md'), NEW)
    const from = stub.calls.length

    const { code, out } = await importOf(dir, stub.url)

    expect(code).toBe(0)
    expect(out.at(-1)).toBe('Drafts: 1 created, 1 updated, 0 unchanged.')
    const written = stub.calls.slice(from).filter((call) => call.tool.endsWith('_draft'))
    expect(written.map((call) => [call.tool, call.args.id ?? call.args.contentVersion])).toEqual([
      ['update_draft', id(901)],
      ['create_draft', '1.x'],
    ])
    expect(stub.entries.get('docs@1.x/en/install')?.revisions).toEqual([ONE, EDITED])
    expect(stub.entries.get('docs@1.x/en/upgrade')?.revisions).toEqual([NEW])
    expect(stub.entries.get('docs@2.x/en/install')?.revisions).toEqual([TWO])
    expect(stub.entries.has('docs@2.x/en/upgrade')).toBe(false)
    const manifest = JSON.parse(readFileSync(join(dir, '_export.json'), 'utf8'))
    expect(manifest.contentVersion).toEqual({ collection: 'docs', key: '1.x' })
  })

  it('gives the same new file in two versions two idempotency keys', async () => {
    const stub = await site()
    const one = await exported(stub, '1.x')
    const two = await exported(stub, '2.x')
    writeFileSync(join(one, 'docs/en/upgrade.md'), NEW)
    writeFileSync(join(two, 'docs/en/upgrade.md'), NEW)

    expect((await importOf(one, stub.url)).code).toBe(0)
    expect((await importOf(two, stub.url)).code).toBe(0)

    expect(stub.replays).toEqual([])
    expect(stub.entries.get('docs@2.x/en/upgrade')?.revisions).toEqual([NEW])
  })

  it('refuses a flag that names another version than the export', async () => {
    const stub = await site()
    const dir = await exported(stub, '1.x')
    writeFileSync(join(dir, 'docs/en/install.md'), EDITED)

    const { code, err } = await importOf(dir, stub.url, ['--content-version', '2.x'])

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware import: the export is of the version 1.x, not 2.x: its ids are of 1.x. Import it without --content-version, or export 2.x into a new directory. Nothing was sent.',
    ])
    expect(stub.entries.get('docs@2.x/en/install')?.revisions).toEqual([TWO])
  })

  it('refuses Markdown of a collection with versions when no version is named, before any read of an entry', async () => {
    const stub = await site()
    const dir = temp.make({ 'docs/en/install.md': EDITED })

    const { code, err } = await importOf(dir, stub.url)

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware import: the collection docs has versions, 1.x (stable), 2.x (latest): name one with --content-version <key>, and use a directory with that collection alone. Nothing was written.',
    ])
    expect(stub.calls.map((call) => call.tool)).toEqual(['describe_site'])
  })

  it('accepts the retry it suggests for a directory with several collections', async () => {
    const stub = await site({
      site: { key: 'acme', locales: ['en'], collections: ['blog', 'docs'] },
    })
    const dir = temp.make({ 'docs/en/install.md': EDITED, 'blog/en/intro.md': NEW })
    const args = ['--content-version', '1.x']
    const { err } = await importOf(dir, stub.url, args)
    expect(err).toEqual([
      'hollware import: --content-version names a version of one collection: use a directory containing only docs. Nothing was written.',
    ])
    const one = temp.make({ 'docs/en/install.md': EDITED })
    expect((await importOf(one, stub.url, args)).code).toBe(0)
  })

  it('refuses an alias: a write goes to a version', async () => {
    const stub = await site()
    const dir = temp.make({ 'docs/en/install.md': EDITED })

    const { code, err } = await importOf(dir, stub.url, ['--content-version', 'stable'])

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware import: "stable" is an alias of the version 1.x, and a write goes to a version, never through an alias: --content-version 1.x. Nothing was written.',
    ])
  })

  it('refuses a key the collection does not have, listing the ones it has', async () => {
    const stub = await site()
    const dir = temp.make({ 'docs/en/install.md': EDITED })

    const { code, err } = await importOf(dir, stub.url, ['--content-version', '3.x'])

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware import: the collection docs has no version "3.x": it has 1.x (stable), 2.x (latest). Nothing was written.',
    ])
  })

  it('imports Markdown without an export into the version named', async () => {
    const stub = await site()
    const dir = temp.make({ 'docs/en/install.md': EDITED })

    const { code } = await importOf(dir, stub.url, ['--content-version', '2.x'])

    expect(code).toBe(0)
    expect(stub.entries.get('docs@2.x/en/install')?.revisions).toEqual([TWO, EDITED])
    expect(stub.entries.get('docs@1.x/en/install')?.revisions).toEqual([ONE])
  })
})

describe('hollware promote --content-version', () => {
  async function pair(versions = DOCS): Promise<{
    source: StubServer
    target: StubServer
    cwd: string
    promote: (args: string[]) => ReturnType<typeof run>
  }> {
    const source = await site({ versions })
    const target = await startStub({
      token: TO_TOKEN,
      site: { key: 'production', locales: ['en'], collections: ['docs'] },
      versions: DOCS,
    })
    stubs.push(target)
    const cwd = temp.make({ 'from.token': `${TOKEN}\n`, 'to.token': `${TO_TOKEN}\n` })
    const promote = (args: string[]) =>
      run(
        [
          'promote',
          '--from',
          source.url,
          '--from-token-file',
          'from.token',
          '--to',
          target.url,
          '--to-token-file',
          'to.token',
          '--publish',
          ...args,
        ],
        { cwd },
      )
    return { source, target, cwd, promote }
  }

  it('reads the version in the source and writes the same version in the destination, with a state of its own', async () => {
    const { target, cwd, promote } = await pair()

    const { code } = await promote(['--content-version', '2.x'])

    expect(code).toBe(0)
    expect(target.entries.get('docs@2.x/en/install')?.revisions).toEqual([TWO])
    expect(target.entries.has('docs@1.x/en/install')).toBe(false)
    const [state = ''] = readdirSync(join(cwd, '.hollware'))
    expect(state).toMatch(/-2\.x\.json$/)
    expect(JSON.parse(readFileSync(join(cwd, '.hollware', state), 'utf8')).contentVersion).toBe(
      '2.x',
    )
  })

  it('refuses a collection with versions when no version is named', async () => {
    const { target, promote } = await pair()

    const { code, err } = await promote([])

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware promote: the collection docs has versions, 1.x (stable), 2.x (latest): name one with --content-version <key>, and its collection alone with --collection. Nothing was written.',
    ])
    expect(target.entries.size).toBe(0)
  })

  it('refuses a version the destination lacks', async () => {
    const { target, promote } = await pair({
      docs: { versions: ['1.x', '2.x', '3.x'], aliases: { stable: '1.x' } },
    })

    const { code, err } = await promote(['--content-version', '3.x'])

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware promote: in the destination, the collection docs has no version "3.x": it has 1.x (stable), 2.x (latest). Nothing was written.',
    ])
    expect(target.entries.size).toBe(0)
  })

  it('refuses a state file of another version', async () => {
    const { cwd, promote } = await pair()
    expect((await promote(['--content-version', '2.x', '--state', 'state.json'])).code).toBe(0)

    const { code, err } = await promote(['--content-version', '1.x', '--state', 'state.json'])

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware promote: the state state.json is of the version 2.x, not of the version 1.x: give each version its own --state.',
    ])
    expect(existsSync(join(cwd, 'state.json'))).toBe(true)
  })
})
