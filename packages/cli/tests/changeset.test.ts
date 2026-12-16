import { afterEach, describe, expect, it } from 'vite-plus/test'
import { run } from './support/io.ts'
import { startStub, type StubChangeset, type StubServer } from './support/stub-hollware.ts'

const TOKEN = `hw_pat_${'c'.repeat(52)}`
const stubs: StubServer[] = []

afterEach(async () => {
  for (const stub of stubs.splice(0)) await stub.close()
})

const changeset = (id: number, title: string, status: 'open' | 'abandoned'): StubChangeset => ({
  id: `chs_${String(id).padStart(26, '0')}`,
  title,
  status,
  createdBy: 'usr_00000000000000000000000001',
  createdAt: `2026-12-0${id}T10:00:00.000Z`,
  updatedAt: `2026-12-0${id}T10:00:00.000Z`,
  abandonedAt: status === 'open' ? null : `2026-12-0${id}T11:00:00.000Z`,
  activatedAt: null,
  releaseId: null,
  generation: 0,
})

async function serve(
  changesets: StubChangeset[],
  pageSize?: number,
  evidence?: { current: number; stale: number },
): Promise<StubServer> {
  const stub = await startStub({
    token: TOKEN,
    changesets,
    ...(pageSize === undefined ? {} : { pageSize }),
    ...(evidence === undefined ? {} : { evidence }),
  })
  stubs.push(stub)
  return stub
}

function runChangeset(args: string[]) {
  return run(['changeset', ...args], { readStdin: () => Promise.resolve(`${TOKEN}\n`) })
}

describe('hollware changeset', () => {
  it('lists the open ChangeSets over every page, or the abandoned ones', async () => {
    const stub = await serve(
      [
        changeset(3, 'Winter sale', 'open'),
        changeset(2, 'Old idea', 'abandoned'),
        changeset(1, 'Summer campaign', 'open'),
      ],
      1,
    )

    const open = await runChangeset(['list', '--url', stub.url])
    const abandoned = await runChangeset(['list', '--abandoned', '--url', stub.url])

    expect(open.code).toBe(0)
    expect(open.out).toEqual([
      [
        'chs_00000000000000000000000003  2026-12-03T10:00:00.000Z  Winter sale',
        'chs_00000000000000000000000001  2026-12-01T10:00:00.000Z  Summer campaign',
      ].join('\n'),
    ])
    expect(abandoned.out).toEqual([
      'chs_00000000000000000000000002  2026-12-02T10:00:00.000Z  Old idea',
    ])
  })

  it('says when there is none to list', async () => {
    const stub = await serve([])

    const listed = await runChangeset(['list', '--url', stub.url])

    expect([listed.code, listed.out]).toEqual([0, ['No open ChangeSets.']])
  })

  it('opens a ChangeSet with its title, and reads it', async () => {
    const stub = await serve([])

    const created = await runChangeset(['create', 'Summer campaign', '--url', stub.url])
    const read = await runChangeset(['get', 'chs_00000000000000000000000001', '--url', stub.url])

    expect(created.out).toEqual(['Opened chs_00000000000000000000000001: Summer campaign'])
    expect(stub.calls.map((call) => [call.tool, call.args])).toContainEqual([
      'create_changeset',
      { title: 'Summer campaign' },
    ])
    expect(read.out).toEqual([
      [
        'chs_00000000000000000000000001: Summer campaign',
        '  status: open',
        '  opened: 2026-12-11T10:00:00.000Z by usr_00000000000000000000000001',
        '  generation: 0 (4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945)',
        '  base: activation 3 of the site',
        '  approval: void (production_moved), decision 1 by usr_00000000000000000000000002 at 2026-12-11T11:00:00.000Z, of generation 0 on activation 2',
        `  evidence: 1 current, 2 stale, snapshot v1.0.4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945.3.7.${'d'.repeat(64)}`,
      ].join('\n'),
    ])
  })

  it('gives the snapshot to record evidence at when there is no evidence yet', async () => {
    const stub = await serve([changeset(1, 'Summer campaign', 'open')], undefined, {
      current: 0,
      stale: 0,
    })

    const read = await runChangeset(['get', 'chs_00000000000000000000000001', '--url', stub.url])

    expect(read.out.join('\n').split('\n').at(-1)).toBe(
      `  evidence: 0 current, 0 stale, snapshot v1.0.4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945.3.7.${'d'.repeat(64)}`,
    )
  })

  it('abandons an open ChangeSet, and refuses one that is not open or not there', async () => {
    const stub = await serve([changeset(1, 'Summer campaign', 'open')])
    const id = 'chs_00000000000000000000000001'

    const abandoned = await runChangeset(['abandon', id, '--url', stub.url])
    const again = await runChangeset(['abandon', id, '--url', stub.url])
    const read = await runChangeset(['get', id, '--url', stub.url])
    const missing = await runChangeset(['get', 'chs_00000000000000000000000009', '--url', stub.url])

    expect([abandoned.code, abandoned.out]).toEqual([
      0,
      [`Abandoned ${id}: nothing of it reaches the site.`],
    ])
    expect([again.code, again.err]).toEqual([
      1,
      [
        `hollware changeset abandon: ${id} is not open: it was abandoned at 2026-12-11T11:00:00.000Z.`,
      ],
    ])
    expect(read.out.join('\n')).toContain('  abandoned: 2026-12-11T11:00:00.000Z')
    expect([missing.code, missing.err]).toEqual([
      1,
      [
        'hollware changeset get: there is no ChangeSet chs_00000000000000000000000009 in this site.',
      ],
    ])
  })

  it('refuses an action it does not know, and --abandoned out of list', async () => {
    const unknown = await runChangeset(['close', 'chs_00000000000000000000000001'])
    const misplaced = await runChangeset(['get', 'chs_1', '--abandoned', '--url', 'https://x'])

    expect(unknown.err).toEqual([
      'hollware changeset: changeset takes list, create <title>, get <id> or abandon <id>. Run "hollware changeset --help" for the options.',
    ])
    expect(misplaced.err).toEqual([
      'hollware changeset get: --abandoned goes with list only. Run "hollware changeset get --help" for the options.',
    ])
  })
})
