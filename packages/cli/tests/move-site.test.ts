import { describe, expect, it } from 'vite-plus/test'

import { d1, fakeWrangler } from './support/fake-wrangler.ts'
import { run } from './support/io.ts'
import { tempDirs, WRANGLER_JSONC } from './support/project.ts'

const temp = tempDirs()
const SITES = 'SELECT id FROM sites ORDER BY id;'
const WITH_SITES = `{ "durable_objects": { "bindings": [{ "name": "SITES", "class_name": "SiteStore" }] }, "migrations": [{ "tag": "v1", "new_sqlite_classes": ["SiteStore"] }],${WRANGLER_JSONC.slice(1)}`

function project(config: string, ...answers: ReturnType<typeof d1>[]) {
  const cwd = temp.make({ 'wrangler.jsonc': config })
  const wrangler = fakeWrangler(...answers)
  return { wrangler, run: (argv: string[]) => run(argv, { cwd, wrangler: wrangler.run }) }
}

describe('hollware move-site', () => {
  it('marks the site as moving, only from D1, and says what happens next', async () => {
    const { wrangler, run: move } = project(
      WITH_SITES,
      d1([{ id: 'blog' }]),
      d1([], [{ store: 'moving' }]),
    )

    const { code, out, err } = await move(['move-site'])

    expect([code, err]).toEqual([0, []])
    expect(wrangler.calls.map((call) => call.args)).toEqual([
      ['d1', 'execute', 'DB', '--local', '--json', '--command', SITES],
      [
        'd1',
        'execute',
        'DB',
        '--local',
        '--json',
        '--command',
        "UPDATE sites SET store = 'moving' WHERE id = 'blog' AND store = 'd1'; SELECT store FROM sites WHERE id = 'blog';",
      ],
    ])
    expect(out).toEqual([
      'The site "blog" moves to its SiteStore: the cron copies it within a minute, and its writes answer unavailable until then. Run hollware move-site again to see when it is done.',
    ])
  })

  it('says when the site of the remote database named keeps its content in its SiteStore', async () => {
    const { wrangler, run: move } = project(
      WITH_SITES,
      d1([{ id: 'blog' }, { id: 'docs' }]),
      d1([], [{ store: 'site' }]),
    )

    const { code, out } = await move(['move-site', '--site', 'docs', '--remote'])

    expect(code).toBe(0)
    expect(wrangler.calls[1]?.args.slice(3, 4)).toEqual(['--remote'])
    expect(wrangler.calls[1]?.args[6]).toContain("WHERE id = 'docs' AND store = 'd1'")
    expect(out).toEqual(['The site "docs" keeps its content in its SiteStore.'])
  })

  it('refuses a project whose Worker binds no SiteStore, before it touches the database', async () => {
    const { wrangler, run: move } = project(WRANGLER_JSONC)

    const { code, err } = await move(['move-site'])

    expect(code).toBe(1)
    expect(err).toEqual([
      'hollware move-site: the Worker has no SiteStore to move the site to. Add "durable_objects": { "bindings": [{ "name": "SITES", "class_name": "SiteStore" }] } and "migrations": [{ "tag": "v1", "new_sqlite_classes": ["SiteStore"] }] to wrangler.jsonc, and export { SiteStore } from \'@hollware/server\' in the main module, as the starter has them.',
    ])
    expect(wrangler.calls).toEqual([])
  })
})
