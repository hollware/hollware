import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { run } from './support/io.ts'
import { tempDirs } from './support/project.ts'
import {
  startStub,
  type RecordedCall,
  type StubChangeset,
  type StubOptions,
  type StubServer,
} from './support/stub-hollware.ts'

const TOKEN = `hw_pat_${'a'.repeat(52)}`

const temp = tempDirs()
const stubs: StubServer[] = []

afterEach(async () => {
  for (const stub of stubs.splice(0)) await stub.close()
})

const GUIDE = '---\ntitle: Guide\n---\n\nIntro.\n\n## One\n\nFirst.\n\n## Two\n\nSecond.\n'
const EDITED = GUIDE.replace('Second.', 'Second, edited.')
const NOTE = '---\ntitle: Note\n---\n\n# Note\n'

const id = (n: number): string => `ent_${String(n).padStart(26, '0')}`
const sec = (n: number): string => `sec_${String(n).padStart(26, '0')}`
const CHANGESET = `chs_${'1'.padStart(26, '0')}`

function changesetOf(status: StubChangeset['status']): StubChangeset {
  return {
    id: CHANGESET,
    title: 'Spring copy',
    status,
    createdBy: 'usr_00000000000000000000000001',
    createdAt: '2026-12-11T10:00:00.000Z',
    updatedAt: '2026-12-11T10:00:00.000Z',
    abandonedAt: status === 'abandoned' ? '2026-12-11T11:00:00.000Z' : null,
    activatedAt: null,
    releaseId: null,
    generation: 0,
  }
}

async function site(options: Partial<StubOptions> = {}): Promise<StubServer> {
  const stub = await startStub({ token: TOKEN, ...options })
  stubs.push(stub)
  stub.entries.set('blog/en/guide', {
    id: id(901),
    collection: 'blog',
    locale: 'en',
    slug: 'guide',
    version: 2,
    revisions: ['---\ntitle: Guide\n---\n\nIntro.\n', GUIDE],
    published: null,
    schemaVersion: 'sv_blog_3',
    fieldHashes: { title: 'f'.repeat(64) },
  })
  stub.entries.set('blog/en/note', {
    id: id(902),
    collection: 'blog',
    locale: 'en',
    slug: 'note',
    version: 1,
    revisions: [NOTE],
    published: null,
  })
  return stub
}

function stdin(cwd: string) {
  return { cwd, readStdin: () => Promise.resolve(`${TOKEN}\n`) }
}

async function exported(stub: StubServer): Promise<string> {
  const base = temp.make()
  const done = await run(['export', 'out', '--url', stub.url], stdin(base))
  expect(done.code).toBe(0)
  return join(base, 'out')
}

function importOf(dir: string, url: string, args: string[] = []) {
  return run(['import', dir, '--url', url, ...args], stdin(dir))
}

const writes = (stub: StubServer, from = 0): RecordedCall[] =>
  stub.calls.slice(from).filter((call) => call.tool.endsWith('_draft'))

function edit(dir: string, path: string, markdown: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), markdown)
}

describe('hollware export writes the ids beside the Markdown', () => {
  it('writes _export.json: by file, the id, the version and revision exported, its schemaVersion, the SHA-256 of the file, its field hashes and its sections; the Markdown holds no id', async () => {
    const stub = await site()

    const dir = await exported(stub)

    expect(readFileSync(join(dir, 'blog/en/guide.md'), 'utf8')).toBe(GUIDE)
    expect(JSON.parse(readFileSync(join(dir, '_export.json'), 'utf8'))).toEqual({
      site: 'blog',
      entries: {
        'blog/en/guide.md': {
          id: id(901),
          version: 2,
          revision: 'rev_00000000000000000000000002',
          schemaVersion: 'sv_blog_3',
          sha256: '558e9f2b625e71b36f2632916909910141a569107c773e9bd99f641247755cc6',
          fieldHashes: { title: 'f'.repeat(64) },
          sections: [
            {
              id: sec(1),
              heading: null,
              level: 0,
              hash: 'a4209f80acf231e84bb6e0efafa86be4b58e8b1e62c1e82836de1772a3dfd2c6',
            },
            {
              id: sec(2),
              heading: 'One',
              level: 2,
              hash: '8f353c2a35fc4a133c1187f1f1941334e733f880dd2b532f6f2586006d961b8a',
            },
            {
              id: sec(3),
              heading: 'Two',
              level: 2,
              hash: '8613c07c4df700515d50fc94ee227c6fe5dc97eddb62661c1d1bfe49c1106822',
            },
          ],
        },
        'blog/en/note.md': {
          id: id(902),
          version: 1,
          revision: 'rev_00000000000000000000000001',
          schemaVersion: null,
          sha256: '4e36e8c3fac68ba72df8ec2d96419544f783b44af3d0019487892d14e56f34be',
          fieldHashes: null,
          sections: [
            {
              id: sec(4),
              heading: 'Note',
              level: 1,
              hash: 'c2f92031c1bdc84166a86e6003926514861b838b5cda62775be8cc6fd066caac',
            },
          ],
        },
      },
    })
  })
})

describe('hollware import of an export edited outside Hollware', () => {
  it('writes nothing for a file that is as exported, even when the site changed it since', async () => {
    const stub = await site()
    const dir = await exported(stub)
    const entry = stub.entries.get('blog/en/note')
    entry?.revisions.push('---\ntitle: Note\n---\n\n# Note\nNewer.\n')
    if (entry !== undefined) entry.version = 2
    const from = stub.calls.length

    const { code, out } = await importOf(dir, stub.url)

    expect(code).toBe(0)
    expect(writes(stub, from)).toEqual([])
    expect(out.at(-1)).toBe('Drafts: 0 created, 0 updated, 2 unchanged.')
    expect(entry?.revisions.at(-1)).toBe('---\ntitle: Note\n---\n\n# Note\nNewer.\n')
  })

  it('writes an edited section on the revision exported, and only that section changes, keeping its id', async () => {
    const stub = await site()
    const dir = await exported(stub)
    edit(dir, 'blog/en/guide.md', EDITED)
    const from = stub.calls.length

    const { code, out } = await importOf(dir, stub.url)

    expect(code).toBe(0)
    expect(out.slice(-3)).toEqual([
      `updated    blog/en/guide  ${id(901)}  v3`,
      `unchanged  blog/en/note  ${id(902)}  v1`,
      'Drafts: 0 created, 1 updated, 1 unchanged.',
    ])
    expect(writes(stub, from)).toEqual([
      {
        tool: 'update_draft',
        args: {
          id: id(901),
          version: 2,
          markdown: EDITED,
          idempotencyKey:
            'hollware-import:09d5ca9e2ff264fc53362f3dfa2620bee1ec064f286bf3468d5ff5ce167016c3',
        },
      },
    ])
    expect(stub.entries.get('blog/en/guide')?.sections).toEqual([
      {
        id: sec(1),
        heading: null,
        level: 0,
        anchor: null,
        hash: 'a4209f80acf231e84bb6e0efafa86be4b58e8b1e62c1e82836de1772a3dfd2c6',
      },
      {
        id: sec(2),
        heading: 'One',
        level: 2,
        anchor: 'one',
        hash: '8f353c2a35fc4a133c1187f1f1941334e733f880dd2b532f6f2586006d961b8a',
      },
      {
        id: sec(3),
        heading: 'Two',
        level: 2,
        anchor: 'two',
        hash: 'dd4e02db2915d952343ea56775af56b3302104f0431e59f29c92542df03caca3',
      },
    ])
  })

  it('a second run of the same import whose _export.json was not written replays its write instead of meeting the version it made', async () => {
    const stub = await site()
    const dir = await exported(stub)
    const before = readFileSync(join(dir, '_export.json'), 'utf8')
    edit(dir, 'blog/en/guide.md', EDITED)
    await importOf(dir, stub.url)
    writeFileSync(join(dir, '_export.json'), before)

    const again = await importOf(dir, stub.url)

    expect(again.err).toEqual([])
    expect(again.code).toBe(0)
    expect(again.out.at(-1)).toBe('Drafts: 0 created, 1 updated, 1 unchanged.')
    expect(stub.replays.map((call) => call.tool)).toEqual(['update_draft'])
    expect(stub.entries.get('blog/en/guide')?.revisions).toHaveLength(3)
  })

  it('does not adopt a later edit as the base of a replayed import', async () => {
    const stub = await site()
    const dir = await exported(stub)
    const path = join(dir, '_export.json')
    const before = readFileSync(path, 'utf8')
    edit(dir, 'blog/en/guide.md', EDITED)
    await importOf(dir, stub.url)
    writeFileSync(path, before)
    const guide = stub.entries.get('blog/en/guide')
    guide?.revisions.push(GUIDE + 'Theirs.\n')
    if (guide) guide.version = 4
    const retry = await importOf(dir, stub.url)
    const kept = readFileSync(path, 'utf8')
    edit(dir, 'blog/en/guide.md', EDITED + 'Another edit.\n')
    const later = await importOf(dir, stub.url)
    expect([
      retry.code,
      JSON.parse(kept).entries['blog/en/guide.md'].version,
      later.code,
      guide?.revisions.at(-1),
    ]).toEqual([1, 2, 1, GUIDE + 'Theirs.\n'])
  })

  it('leaves an entry the site changed since the export as the site has it, writes the rest, and says what to do', async () => {
    const stub = await site()
    const dir = await exported(stub)
    edit(dir, 'blog/en/guide.md', EDITED)
    edit(dir, 'blog/en/note.md', `${NOTE}Mine.\n`)
    const guide = stub.entries.get('blog/en/guide')
    guide?.revisions.push(`${GUIDE}Theirs.\n`)
    if (guide !== undefined) guide.version = 3

    const { code, out, err } = await importOf(dir, stub.url)

    expect(code).toBe(1)
    expect(out.slice(-3)).toEqual([
      'conflict   blog/en/guide  the site is at version 3, and the export was of version 2',
      `updated    blog/en/note  ${id(902)}  v2`,
      'Drafts: 0 created, 1 updated, 0 unchanged, 1 in conflict.',
    ])
    expect(err).toEqual([
      'hollware import: 1 entry changed on the site since the export, so nothing was written over it (see above). Export again into a new directory, carry your edits over to its files and import that.',
    ])
    expect(guide?.revisions.at(-1)).toBe(`${GUIDE}Theirs.\n`)
    expect(stub.entries.get('blog/en/note')?.revisions.at(-1)).toBe(`${NOTE}Mine.\n`)
  })

  it('with --publish, publishes nothing when an entry is in conflict', async () => {
    const stub = await site()
    const dir = await exported(stub)
    edit(dir, 'blog/en/guide.md', EDITED)
    rmSync(join(dir, 'blog/en/note.md'))
    stub.entries.delete('blog/en/guide')

    const { code, out, err } = await importOf(dir, stub.url, ['--publish'])

    expect(code).toBe(1)
    expect(out.slice(-2)).toEqual([
      'conflict   blog/en/guide  the entry is gone from the site since the export',
      'Drafts: 0 created, 0 updated, 0 unchanged, 1 in conflict.',
    ])
    expect(err).toEqual([
      'hollware import: 1 entry changed on the site since the export, so nothing was written over it (see above). Nothing was published. Export again into a new directory, carry your edits over to its files and import that.',
    ])
    expect(stub.calls.map((call) => call.tool)).not.toContain('publish')
  })

  it('counts an unedited file whose entry is gone as in conflict, and joins it to the files that failed', async () => {
    const stub = await site({
      toolError: (call) => (call.tool === 'create_draft' ? 'the store is unavailable.' : undefined),
    })
    const dir = await exported(stub)
    stub.entries.delete('blog/en/note')
    edit(dir, 'blog/en/later.md', '---\ntitle: Later\n---\n\n# Later\n')

    const { code, out, err } = await importOf(dir, stub.url, ['--publish'])

    expect(code).toBe(1)
    expect(out.slice(-4)).toEqual([
      `unchanged  blog/en/guide  ${id(901)}  v2`,
      'failed     blog/en/later  create_draft failed: the store is unavailable.',
      'conflict   blog/en/note  the entry is gone from the site since the export',
      'Drafts: 0 created, 0 updated, 1 unchanged, 1 in conflict, 1 failed.',
    ])
    expect(err).toEqual([
      'hollware import: 1 file could not be imported (see above). Nothing was published. Fix it and run the import again: what is already there stays unchanged. 1 entry changed on the site since the export, so nothing was written over it (see above). Export again into a new directory, carry your edits over to its files and import that.',
    ])
  })

  it('creates a new file of the directory, and leaves one whose path the site took since the export', async () => {
    const stub = await site()
    const dir = await exported(stub)
    edit(dir, 'blog/en/new.md', '---\ntitle: New\n---\n\n# New\n')
    edit(dir, 'blog/es/taken.md', '---\ntitle: Mine\n---\n\n# Mine\n')
    stub.entries.set('blog/es/taken', {
      id: id(903),
      collection: 'blog',
      locale: 'es',
      slug: 'taken',
      version: 1,
      revisions: ['---\ntitle: Theirs\n---\n\n# Theirs\n'],
      published: null,
    })

    const { code, out } = await importOf(dir, stub.url)

    expect(code).toBe(1)
    expect(out).toContain(
      `conflict   blog/es/taken  the site has an entry at this path, ${id(903)}, that the export did not have`,
    )
    expect(out).toContain(`created    blog/en/new  ${id(1)}  v1`)
    expect(
      stub.calls.filter((call) => call.tool === 'create_draft').map((call) => call.args),
    ).toEqual([
      {
        collection: 'blog',
        locale: 'en',
        slug: 'new',
        markdown: '---\ntitle: New\n---\n\n# New\n',
        idempotencyKey:
          'hollware-import:d21eb6552598a0ec951cda7cc1c11c6224df6b6ce07845cba02d06e1d4bea5f2',
      },
    ])
    expect(stub.entries.get('blog/es/taken')?.revisions).toHaveLength(1)
  })

  it('imports an export of another site as new Markdown, by collection, locale and slug, and leaves its _export.json as it is', async () => {
    const stub = await site()
    const dir = await exported(stub)
    const manifest = readFileSync(join(dir, '_export.json'), 'utf8')
    const other = await startStub({
      token: TOKEN,
      site: { key: 'docs', locales: ['en'], collections: ['blog'] },
    })
    stubs.push(other)

    const { code, out } = await importOf(dir, other.url)

    expect(code).toBe(0)
    expect(out).toContain(
      `${dir}/_export.json is of the site blog, and this is docs: its files go in as new Markdown, by collection, locale and slug, and it stays as it is.`,
    )
    expect(out.at(-1)).toBe('Drafts: 2 created, 0 updated, 0 unchanged.')
    expect(readFileSync(join(dir, '_export.json'), 'utf8')).toBe(manifest)
  })

  it('refuses an _export.json that is not as an export writes it, before it connects', async () => {
    const stub = await site()
    const dir = await exported(stub)
    writeFileSync(join(dir, '_export.json'), '{"site":"blog","entries":{"a.md":{"id":"x"}}}')
    const broken = await exported(stub)
    writeFileSync(join(broken, '_export.json'), '{')
    const from = stub.calls.length

    const shape = await importOf(dir, stub.url)
    const json = await importOf(broken, stub.url)

    expect([shape.code, json.code]).toEqual([1, 1])
    expect(shape.err[0]).toMatch(
      /^hollware import: .*\/_export\.json is not as an export writes it \(entries\.a\.md\.id: .+\): put back the one the export wrote, or remove it to import the files as new Markdown\. Nothing was sent\.$/,
    )
    expect(json.err).toEqual([
      `hollware import: ${broken}/_export.json is not JSON: put back the one the export wrote, or remove it to import the files as new Markdown. Nothing was sent.`,
    ])
    expect(stub.calls.length).toBe(from)
  })
})

const AGAIN = EDITED.replace('First.', 'First, edited.')

const manifestOf = (dir: string): { site: string; entries: Record<string, unknown> } =>
  JSON.parse(readFileSync(join(dir, '_export.json'), 'utf8'))

describe('hollware import writes back into _export.json what it wrote', () => {
  it('edit, import, edit again and import: the second import writes on the revision the first wrote, with no conflict', async () => {
    const stub = await site()
    const dir = await exported(stub)
    edit(dir, 'blog/en/guide.md', EDITED)
    const first = await importOf(dir, stub.url)
    edit(dir, 'blog/en/guide.md', AGAIN)
    const from = stub.calls.length

    const second = await importOf(dir, stub.url)

    expect([first.code, second.code, second.err]).toEqual([0, 0, []])
    expect(second.out.slice(-3)).toEqual([
      `updated    blog/en/guide  ${id(901)}  v4`,
      `unchanged  blog/en/note  ${id(902)}  v1`,
      'Drafts: 0 created, 1 updated, 1 unchanged.',
    ])
    expect(writes(stub, from).map((call) => [call.args['id'], call.args['version']])).toEqual([
      [id(901), 3],
    ])
    expect(stub.entries.get('blog/en/guide')?.revisions.at(-1)).toBe(AGAIN)
    expect(manifestOf(dir).entries['blog/en/guide.md']).toEqual({
      id: id(901),
      version: 4,
      revision: 'rev_00000000000000000000000004',
      schemaVersion: 'sv_blog_3',
      sha256: 'bfadb8db2386f29e7eafd0e7c9847877a6914b8c4c611fd1953fdf319b4c3bd3',
      fieldHashes: { title: 'f'.repeat(64) },
      sections: [
        {
          id: sec(1),
          heading: null,
          level: 0,
          hash: 'a4209f80acf231e84bb6e0efafa86be4b58e8b1e62c1e82836de1772a3dfd2c6',
        },
        {
          id: sec(2),
          heading: 'One',
          level: 2,
          hash: '8cca353192d3f8b875a68462cc1d386f5b1458b12ac56f9a8bac3d8bf341b184',
        },
        {
          id: sec(3),
          heading: 'Two',
          level: 2,
          hash: 'dd4e02db2915d952343ea56775af56b3302104f0431e59f29c92542df03caca3',
        },
      ],
    })
  })

  it('adds a file the import created, and keeps the entry of a file in conflict as it was', async () => {
    const stub = await site()
    const dir = await exported(stub)
    const before = manifestOf(dir)
    edit(dir, 'blog/en/note.md', `${NOTE}Mine.\n`)
    edit(dir, 'blog/en/fresh.md', '---\ntitle: Fresh\n---\n\n# Fresh\n')
    const note = stub.entries.get('blog/en/note')
    note?.revisions.push(`${NOTE}Theirs.\n`)
    if (note !== undefined) note.version = 2

    const { code } = await importOf(dir, stub.url)

    expect(code).toBe(1)
    expect(manifestOf(dir)).toEqual({
      site: 'blog',
      entries: {
        ...before.entries,
        'blog/en/fresh.md': {
          id: id(1),
          version: 1,
          revision: 'rev_00000000000000000000000001',
          schemaVersion: null,
          sha256: '04cb4eef249e6ae462f40ac54f8b8cf92af7d7704ea6be380cd81d6cf01eca65',
          fieldHashes: null,
          sections: [
            {
              id: sec(5),
              heading: 'Fresh',
              level: 1,
              hash: '4e46388551b050b7bd5ed986922c4ef27f9b186e4d89c87705b576bab1b54a62',
            },
          ],
        },
      },
    })
  })

  it('keeps what it wrote in _export.json when the import stops halfway, and the next run replays the write it did not record', async () => {
    let armed = true
    let down = false
    const stub = await site({
      before: (call) => {
        if (armed && call.tool === 'update_draft' && call.args['id'] === id(902)) {
          armed = false
          down = true
        }
      },
      respond: () => (down ? new Response('maintenance', { status: 503 }) : undefined),
    })
    const dir = await exported(stub)
    edit(dir, 'blog/en/guide.md', EDITED)
    edit(dir, 'blog/en/note.md', `${NOTE}Mine.\n`)
    const before = manifestOf(dir)

    const stopped = await importOf(dir, stub.url)

    expect(stopped.code).toBe(1)
    expect(manifestOf(dir).entries).toEqual({
      ...before.entries,
      'blog/en/guide.md': expect.objectContaining({
        version: 3,
        revision: 'rev_00000000000000000000000003',
      }),
    })
    down = false
    const from = stub.calls.length

    const again = await importOf(dir, stub.url)

    expect([again.code, again.err]).toEqual([0, []])
    expect(writes(stub, from).map((call) => [call.args['id'], call.args['version']])).toEqual([
      [id(902), 1],
    ])
    expect(stub.replays.map((call) => call.args['id'])).toEqual([id(902)])
    expect(manifestOf(dir).entries['blog/en/note.md']).toMatchObject({
      version: 2,
      revision: 'rev_00000000000000000000000002',
    })
  })

  it('writes an edit on an entry the site only published since, at the version it is at now', async () => {
    const stub = await site()
    const dir = await exported(stub)
    const guide = stub.entries.get('blog/en/guide')
    if (guide !== undefined) Object.assign(guide, { version: 3, published: 1 })
    edit(dir, 'blog/en/guide.md', EDITED)

    const { code, out } = await importOf(dir, stub.url)

    expect(code).toBe(0)
    expect(out).toContain(`updated    blog/en/guide  ${id(901)}  v4`)
    expect(guide?.revisions.at(-1)).toBe(EDITED)
  })

  it('replaces _export.json whole, by a rename, and leaves no temporary file', async () => {
    const stub = await site()
    const dir = await exported(stub)
    const inode = statSync(join(dir, '_export.json')).ino
    edit(dir, 'blog/en/guide.md', EDITED)

    const { code } = await importOf(dir, stub.url)

    expect(code).toBe(0)
    expect(statSync(join(dir, '_export.json')).ino).not.toBe(inode)
    expect(readdirSync(dir).sort()).toEqual(['_export.json', 'blog'])
  })

  it('says the drafts are written when _export.json cannot be written', async () => {
    const stub = await site({
      before: (call) => {
        if (call.tool === 'update_draft') chmodSync(dir, 0o555)
      },
    })
    const dir = await exported(stub)
    const before = readFileSync(join(dir, '_export.json'), 'utf8')
    edit(dir, 'blog/en/guide.md', EDITED)

    const { code, err } = await importOf(dir, stub.url).finally(() => chmodSync(dir, 0o755))

    expect(code).toBe(1)
    expect(err).toEqual([
      expect.stringMatching(
        /^hollware import: could not write .+\/_export\.json: EACCES: .+\. The drafts above are written: export again into a new directory before you edit more\.$/,
      ),
    ])
    expect(readFileSync(join(dir, '_export.json'), 'utf8')).toBe(before)
    expect(stub.entries.get('blog/en/guide')?.revisions.at(-1)).toBe(EDITED)
  })
})

describe('hollware import --changeset', () => {
  it('writes the edits into the open ChangeSet, and the site keeps what it has', async () => {
    const stub = await site({ changesets: [changesetOf('open')] })
    const dir = await exported(stub)
    edit(dir, 'blog/en/guide.md', EDITED)
    edit(dir, 'blog/en/fresh.md', '---\ntitle: Fresh\n---\n\n# Fresh\n')

    const { code, out } = await importOf(dir, stub.url, ['--changeset', CHANGESET])

    expect(code).toBe(0)
    expect(out.slice(-2)).toEqual([
      'Drafts: 1 created, 1 updated, 1 unchanged.',
      `Wrote into the ChangeSet ${CHANGESET}: the site sees nothing of it until a person activates it in the admin.`,
    ])
    expect(writes(stub).map((call) => [call.tool, call.args['changeset']])).toEqual([
      ['create_draft', CHANGESET],
      ['update_draft', CHANGESET],
    ])
    expect(
      stub.calls
        .filter((call) => call.tool === 'validate')
        .map((call) => call.args['changeset'] ?? null),
    ).toEqual([CHANGESET, CHANGESET, CHANGESET])
    expect(
      stub.calls
        .filter((call) => call.tool === 'get_entry' && call.args['formats'] !== undefined)
        .slice(-3)
        .map((call) => call.args['changeset']),
    ).toEqual([CHANGESET, CHANGESET, CHANGESET])
    const guide = stub.entries.get('blog/en/guide')
    expect([guide?.version, guide?.revisions.at(-1), guide?.staged?.markdown]).toEqual([
      2,
      GUIDE,
      EDITED,
    ])
    expect(stub.entries.get('blog/en/fresh')?.bornIn).toBe(CHANGESET)
  })

  it('rejects another owner of the exported path before writing either entry', async () => {
    const stub = await site()
    const dir = await exported(stub)
    const guide = stub.entries.get('blog/en/guide')
    if (guide) stub.entries.set('blog/en/guide', { ...guide, id: id(944) })
    edit(dir, 'blog/en/guide.md', EDITED)
    const from = stub.calls.length
    const result = await importOf(dir, stub.url)
    expect([result.code, writes(stub, from)]).toEqual([1, []])
  })

  it('writes the revision of the ChangeSet into _export.json: a second import into it writes on it, one into the site is in conflict', async () => {
    const stub = await site({ changesets: [changesetOf('open')] })
    const dir = await exported(stub)
    edit(dir, 'blog/en/guide.md', EDITED)
    await importOf(dir, stub.url, ['--changeset', CHANGESET])
    edit(dir, 'blog/en/guide.md', AGAIN)
    const from = stub.calls.length

    const inside = await importOf(dir, stub.url, ['--changeset', CHANGESET])

    expect([inside.code, inside.err]).toEqual([0, []])
    expect(
      writes(stub, from).map((call) => [call.args['version'], call.args['changeset']]),
    ).toEqual([[3, CHANGESET]])
    const guide = stub.entries.get('blog/en/guide')
    expect([guide?.version, guide?.staged?.version, guide?.staged?.markdown]).toEqual([2, 4, AGAIN])
    expect(manifestOf(dir).entries['blog/en/guide.md']).toMatchObject({
      version: 4,
      revision: 'rev_S0000000000000000000000002',
    })
    edit(dir, 'blog/en/guide.md', `${AGAIN}More.\n`)

    const before = stub.calls.length
    const outside = await importOf(dir, stub.url)
    expect(writes(stub, before)).toEqual([])
    expect(outside.code).toBe(1)
    expect(outside.out).toContain(
      'conflict   blog/en/guide  the site is at version 2, and the export was of version 4',
    )
    expect(guide?.revisions.at(-1)).toBe(GUIDE)
  })

  it('does not write into the site on the version of the ChangeSet, when the site reached that version with another revision', async () => {
    const stub = await site({ changesets: [changesetOf('open')] })
    const dir = await exported(stub)
    edit(dir, 'blog/en/guide.md', EDITED)
    await importOf(dir, stub.url, ['--changeset', CHANGESET])
    const guide = stub.entries.get('blog/en/guide')
    guide?.revisions.push(`${GUIDE}Theirs.\n`)
    if (guide !== undefined) guide.version = 3
    edit(dir, 'blog/en/guide.md', AGAIN)
    const from = stub.calls.length

    const { code, out } = await importOf(dir, stub.url)

    expect(code).toBe(1)
    expect(out).toContain(
      'conflict   blog/en/guide  the site is at version 3 with another revision than rev_S0000000000000000000000001, the one the export or the last import had',
    )
    expect(writes(stub, from)).toEqual([])
    expect(guide?.revisions.at(-1)).toBe(`${GUIDE}Theirs.\n`)
  })

  it('refuses a ChangeSet that is not open, or not there, before it writes', async () => {
    const stub = await site({ changesets: [changesetOf('abandoned')] })
    const dir = await exported(stub)
    edit(dir, 'blog/en/guide.md', EDITED)

    const abandoned = await importOf(dir, stub.url, ['--changeset', CHANGESET])
    const missing = await importOf(dir, stub.url, ['--changeset', `chs_${'2'.padStart(26, '0')}`])

    expect(abandoned.err).toEqual([
      `hollware import: the ChangeSet ${CHANGESET} is abandoned, and takes no more changes: "hollware changeset create <title>" opens another. Nothing was sent.`,
    ])
    expect(missing.err).toEqual([
      `hollware import: there is no ChangeSet chs_${'2'.padStart(26, '0')} in this site: "hollware changeset list" shows the open ones. Nothing was sent.`,
    ])
    expect(writes(stub)).toEqual([])
  })

  it('refuses a Hollware without ChangeSets', async () => {
    const stub = await site()
    const dir = await exported(stub)

    const { code, err } = await importOf(dir, stub.url, ['--changeset', CHANGESET])

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware import: this Hollware has no ChangeSets yet: update it, or import without --changeset.',
    ])
  })

  it('refuses a new file under a parent, since a ChangeSet creates entries at the root, and sends nothing', async () => {
    const stub = await site({
      changesets: [changesetOf('open')],
      declared: { blog: { maxDepth: 2 } },
    })
    const dir = await exported(stub)
    edit(dir, 'blog/en/guide.md', EDITED)
    edit(dir, 'blog/en/guide/child.md', '---\ntitle: Child\n---\n\n# Child\n')

    const { code, err } = await importOf(dir, stub.url, ['--changeset', CHANGESET])

    expect(code).toBe(1)
    expect(err).toEqual([
      [
        `hollware import: 1 new file would go under a parent, and the ChangeSet ${CHANGESET} creates entries at the root only, so nothing was sent:`,
        '  blog/en/guide/child.md',
        'Import them without --changeset, or move them up to <collection>/<locale>/.',
      ].join('\n'),
    ])
    expect(writes(stub)).toEqual([])
  })

  it('writes an entry under a parent that is there, and moves none in the tree, which a ChangeSet does not hold', async () => {
    const stub = await startStub({
      token: TOKEN,
      changesets: [changesetOf('open')],
      declared: { blog: { maxDepth: 2 } },
    })
    stubs.push(stub)
    for (const [n, slugPath] of ['first', 'second', 'first/child'].entries()) {
      const slug = slugPath.split('/').at(-1) ?? slugPath
      stub.entries.set(`blog/en/${slug}`, {
        id: id(910 + n),
        collection: 'blog',
        locale: 'en',
        slug,
        slugPath,
        position: n === 2 ? 0 : n,
        version: 1,
        revisions: [`---\ntitle: ${slug}\n---\n\n# ${slug}\n`],
        published: null,
      })
    }
    const dir = await exported(stub)
    writeFileSync(join(dir, '_order.json'), '{"blog/en":["second","first","first/child"]}')
    edit(dir, 'blog/en/first/child.md', '---\ntitle: child\n---\n\n# child\nMore.\n')
    const moves = () =>
      stub.calls.filter((call) => call.tool === 'move_entry').map((call) => call.args['id'])

    const inside = await importOf(dir, stub.url, ['--changeset', CHANGESET])

    expect(inside.code).toBe(0)
    expect(inside.out).toContain(`updated    blog/en/first/child  ${id(912)}  v2`)
    expect(stub.entries.get('blog/en/child')?.staged?.markdown).toBe(
      '---\ntitle: child\n---\n\n# child\nMore.\n',
    )
    expect(moves()).toEqual([])

    const outside = await importOf(dir, stub.url)

    expect(outside.code).toBe(0)
    expect(moves()).toEqual([id(911)])
  })

  it('takes the id of a ChangeSet, and not with --publish', async () => {
    const title = await run([
      'import',
      '.',
      '--url',
      'https://cms.example.com',
      '--changeset',
      'Spring',
    ])
    const both = await run([
      'import',
      '.',
      '--url',
      'https://cms.example.com',
      '--changeset',
      CHANGESET,
      '--publish',
    ])

    expect([title.code, both.code]).toEqual([1, 1])
    expect(title.err[0]).toBe(
      'hollware import: --changeset takes the id of an open ChangeSet, chs_ and 26 characters, not "Spring": "hollware changeset create <title>" opens one. Run "hollware import --help" for the options.',
    )
    expect(both.err[0]).toBe(
      'hollware import: --changeset and --publish do not go together: a ChangeSet goes live when a person activates it. Run "hollware import --help" for the options.',
    )
  })
})
