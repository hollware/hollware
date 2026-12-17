import { describe, expect, it, vi } from 'vite-plus/test'

import { credentialOf } from '../src/memory.ts'
import { record } from '../src/read.ts'
import {
  auditDue,
  createHollwareAgents,
  LAST_AUDIT,
  roleAt,
  type AgentsEnv,
} from '../src/worker.ts'

describe('roleAt', () => {
  it('takes the roles in turn, ten minutes each', () => {
    expect(
      ['10:00', '10:10', '10:20', '10:30', '10:50'].map((time) =>
        roleAt(Date.parse(`2026-10-15T${time}:00Z`)),
      ),
    ).toEqual(['reviewer', 'translator', 'auditor', 'reviewer', 'auditor'])
  })
})

describe('auditDue', () => {
  it('is due with no audit yet, or once the days have passed', () => {
    expect(auditDue(null, '2026-10-15', 7)).toBe(true)
    expect(auditDue('2026-10-09', '2026-10-15', 7)).toBe(false)
    expect(auditDue('2026-10-08', '2026-10-15', 7)).toBe(true)
  })
})

function fakeHollware(broken: ReadonlySet<string> = new Set()) {
  const calls: { url: string; auth: string | null; tool: string }[] = []
  const outputs: Record<string, object> = {
    describe_site: { outcome: 'ok', site: { locales: ['es', 'en'], collections: [] } },
    list_reviews: { outcome: 'ok', reviews: [] },
    content_stats: { outcome: 'unavailable' },
    get_entry: { outcome: 'not_found' },
    create_draft: { outcome: 'saved', entry: { id: 'ent_1', version: 1 } },
  }
  return {
    calls,
    outputs,
    async fetch(request: Request) {
      const body: unknown = await request.json()
      const params: unknown =
        typeof body === 'object' && body !== null && 'params' in body ? body.params : null
      const tool =
        typeof params === 'object' && params !== null && 'name' in params ? String(params.name) : ''
      calls.push({ url: request.url, auth: request.headers.get('authorization'), tool })
      if (broken.has(tool)) return new Response('upstream failed', { status: 500 })
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: { structuredContent: outputs[tool] ?? {} },
      })
    },
  }
}

function fakeKv() {
  const values = new Map<string, string>()
  const lasting = new Map<string, number | null>()
  return {
    values,
    lasting,
    get: async (key: string) => values.get(key) ?? null,
    put: async (key: string, value: string, options?: { expirationTtl?: number }) => {
      values.set(key, value)
      lasting.set(key, options?.expirationTtl ?? null)
    },
  }
}

describe('createHollwareAgents', () => {
  it('runs one role a run, in turn, and writes the report once in its days', async () => {
    const hollware = fakeHollware()
    const kv = fakeKv()
    const env: AgentsEnv = {
      HOLLWARE: hollware,
      HOLLWARE_PUBLIC_URL: 'https://cms.example.com',
      HOLLWARE_AGENT_TOKEN: 'hw_pat_agents',
      AGENTS_KV: kv,
    }
    let now = new Date()
    const agents = createHollwareAgents({
      model: async () => '',
      auditor: { collection: 'reports', locale: 'en' },
      clock: () => now,
    })
    const toolsAt = async (time: string) => {
      now = new Date(`2026-10-15T${time}:00Z`)
      const before = hollware.calls.length
      await agents.run(env)
      return hollware.calls.slice(before).map((call) => call.tool)
    }

    const reviewer = await toolsAt('10:00')
    const translator = await toolsAt('10:10')
    const auditor = await toolsAt('10:20')
    const auditorAgain = await toolsAt('10:50')
    const auditorLater = await toolsAt('11:20')

    expect([reviewer, translator, auditor, auditorAgain, auditorLater]).toEqual([
      ['describe_site', 'list_reviews'],
      ['describe_site', 'describe_site'],
      ['describe_site'],
      ['describe_site', 'content_stats', 'get_entry', 'create_draft'],
      ['describe_site'],
    ])
    expect(kv.values.get(`grant:${await credentialOf('hw_pat_agents')}:${LAST_AUDIT}`)).toBe(
      '2026-10-15',
    )
    expect(kv.lasting.get(`grant:${await credentialOf('hw_pat_agents')}:audit:stepped`)).toBeNull()
    expect(new Set(hollware.calls.map((call) => `${call.url} ${call.auth}`))).toEqual(
      new Set(['https://cms.example.com/mcp Bearer hw_pat_agents']),
    )
  })

  it('writes no report after a step that failed, and writes a report that failed again after another step', async () => {
    const broken = new Set(['describe_site'])
    const hollware = fakeHollware(broken)
    const env: AgentsEnv = {
      HOLLWARE: hollware,
      HOLLWARE_PUBLIC_URL: 'https://cms.example.com',
      HOLLWARE_AGENT_TOKEN: 'hw_pat_agents',
      AGENTS_KV: fakeKv(),
    }
    const agents = createHollwareAgents({
      model: async () => '',
      auditor: { collection: 'reports', locale: 'en' },
      clock: () => new Date('2026-10-15T10:20:00Z'),
    })
    const toolsWith = async (...failing: string[]) => {
      broken.clear()
      for (const tool of failing) broken.add(tool)
      const before = hollware.calls.length
      await agents.run(env)
      return hollware.calls.slice(before).map((call) => call.tool)
    }
    const report = ['describe_site', 'content_stats', 'get_entry', 'create_draft']

    expect([
      await toolsWith('describe_site'),
      await toolsWith(),
      await toolsWith('create_draft'),
      await toolsWith(),
      await toolsWith(),
      await toolsWith(),
    ]).toEqual([
      ['describe_site'],
      ['describe_site'],
      report,
      ['describe_site'],
      report,
      ['describe_site'],
    ])
  })

  it('checks entries again before a report that falls due right after a step that failed', async () => {
    const broken = new Set<string>()
    const hollware = fakeHollware(broken)
    let now = new Date('2026-10-15T10:20:00Z')
    const agents = createHollwareAgents({
      model: async () => '',
      auditor: { collection: 'reports', locale: 'en' },
      clock: () => now,
    })
    const env: AgentsEnv = {
      HOLLWARE: hollware,
      HOLLWARE_PUBLIC_URL: 'https://cms.example.com',
      HOLLWARE_AGENT_TOKEN: 'hw_pat_agents',
      AGENTS_KV: fakeKv(),
    }
    const reportsAt = async (time: string, ...failing: string[]) => {
      now = new Date(time)
      broken.clear()
      for (const tool of failing) broken.add(tool)
      const before = hollware.calls.length
      await agents.run(env)
      return hollware.calls.slice(before).some((call) => call.tool === 'create_draft')
    }

    expect([
      await reportsAt('2026-10-15T10:20:00Z'),
      await reportsAt('2026-10-15T10:50:00Z'),
      await reportsAt('2026-10-21T23:20:00Z'),
      await reportsAt('2026-10-21T23:50:00Z', 'describe_site'),
      await reportsAt('2026-10-22T00:20:00Z'),
      await reportsAt('2026-10-22T00:50:00Z'),
    ]).toEqual([false, true, false, false, false, true])
  })

  it('posts a report only once its draft is saved, and never writes it again for a webhook that failed', async () => {
    const hollware = fakeHollware()
    const posted = vi.fn(async () => new Response('down', { status: 503 }))
    vi.stubGlobal('fetch', posted)
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {})
    const env: AgentsEnv = {
      HOLLWARE: hollware,
      HOLLWARE_PUBLIC_URL: 'https://cms.example.com',
      HOLLWARE_AGENT_TOKEN: 'hw_pat_agents',
      AGENTS_KV: fakeKv(),
      AGENTS_WEBHOOK_URL: 'https://hooks.example.com/audit',
    }
    const agents = createHollwareAgents({
      model: async () => '',
      auditor: { collection: 'reports', locale: 'en' },
      clock: () => new Date('2026-10-15T10:20:00Z'),
    })
    const runWith = async (entry: object, created: string, updated: string, over = env) => {
      hollware.outputs['get_entry'] = entry
      hollware.outputs['create_draft'] = { outcome: created }
      hollware.outputs['update_draft'] = { outcome: updated }
      const before = [hollware.calls.length, posted.mock.calls.length]
      logged.mockClear()
      await agents.run(over)
      await agents.run(over)
      return [
        hollware.calls
          .slice(before[0])
          .map((call) => call.tool)
          .filter((tool) => tool.endsWith('_draft')),
        posted.mock.calls.length - (before[1] ?? 0),
        logged.mock.calls.flatMap(([line]) => record(JSON.parse(String(line)))['failed'] ?? []),
      ]
    }
    const held = { entry: { id: 'ent_1', version: 1 } }

    const runs = [
      await runWith({}, 'in_trash', 'saved'),
      await runWith(held, 'saved', 'conflict'),
      await runWith({}, 'saved', 'conflict'),
      await runWith(held, 'saved', 'saved'),
      await runWith({}, 'saved', 'saved', { ...env, AGENTS_KV: fakeKv(), AGENTS_WEBHOOK_URL: '' }),
    ]
    logged.mockRestore()
    vi.unstubAllGlobals()

    expect(runs).toEqual([
      [['create_draft'], 0, ['The report audit-2026-10-15 was not saved: in_trash']],
      [['update_draft'], 0, ['The report audit-2026-10-15 was not saved: conflict']],
      [['create_draft'], 1, ['The webhook answered 503']],
      [[], 0, []],
      [['create_draft'], 0, []],
    ])
  })

  it('logs a run that reached the limit of the day as stopped, and any other as failed', async () => {
    const hollware = fakeHollware()
    hollware.outputs['list_reviews'] = { reviews: [{ id: 'rvw_1', entry: {} }] }
    hollware.outputs['get_entry'] = { entry: { markdown: '# One' } }
    const env: AgentsEnv = {
      HOLLWARE: hollware,
      HOLLWARE_PUBLIC_URL: 'https://cms.example.com',
      HOLLWARE_AGENT_TOKEN: 'hw_pat_agents',
      AGENTS_KV: fakeKv(),
    }
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {})
    const runWith = (dailyLimit: number) =>
      createHollwareAgents({
        model: () => Promise.reject(new Error('The model is down.')),
        dailyLimit,
        clock: () => new Date('2026-10-15T10:00:00Z'),
      }).run(env)

    await runWith(0)
    await runWith(1)
    const lines = logged.mock.calls.map(([line]) => Object.keys(JSON.parse(String(line))))
    logged.mockRestore()

    expect(lines).toEqual([
      ['source', 'role', 'stopped'],
      ['source', 'role', 'failed'],
    ])
  })
})
