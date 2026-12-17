import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { breakingChanges, onlyAddsOptional } from './api-compat.ts'

const tool = (input: object, output: object, scopes = ['content:read']) => ({
  'mcp.json': { tools: [{ name: 'get_entry', scopes, input, output }] },
})
const object = (properties: object, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
const outcomes = (...values: string[]) => ({
  anyOf: values.map((outcome) =>
    object({ outcome: { type: 'string', const: outcome }, id: { type: 'string' } }, [
      'outcome',
      'id',
    ]),
  ),
})

describe('an RPC signature that gains options', () => {
  const was =
    'search( site: string, options?: { readonly limit?: number readonly mode?: Mode }): Promise<X>'

  it('fits a minor version when it only gains optional members', () => {
    expect(
      onlyAddsOptional(
        was,
        'search( site: string, options?: { readonly limit?: number readonly mode?: Mode readonly passages?: boolean readonly minScore?: number }): Promise<X>',
      ),
    ).toBe(true)
  })

  it('breaks when a member becomes required, changes its type, or goes', () => {
    expect([
      onlyAddsOptional(
        was,
        'search( site: string, options?: { readonly limit?: number readonly mode?: Mode readonly passages: boolean }): Promise<X>',
      ),
      onlyAddsOptional(
        was,
        'search( site: string, options?: { readonly limit?: string readonly mode?: Mode }): Promise<X>',
      ),
      onlyAddsOptional(
        was,
        'search( site: string, options?: { readonly mode?: Mode }): Promise<X>',
      ),
    ]).toEqual([false, false, false])
  })
})

describe('an RPC signature printed on one line and then on several', () => {
  it('fits a minor version when it only gains an optional member', () => {
    expect(
      onlyAddsOptional(
        'getNavigation( site: string, options?: { readonly contentVersion?: string; readonly locale?: string }): Promise<X>',
        'getNavigation( site: string, options?: { readonly contentVersion?: string readonly locale?: string readonly fallback?: boolean }): Promise<X>',
      ),
    ).toBe(true)
  })
})

describe('an RPC signature that gains a parameter', () => {
  const was = 'getTranslations( site: string, group: string): Promise<X>'

  it('fits a minor version when the new last parameter is optional', () => {
    expect(
      onlyAddsOptional(
        was,
        'getTranslations( site: string, group: string, options?: { readonly contentVersion?: string }): Promise<X>',
      ),
    ).toBe(true)
  })

  it('breaks when the new parameter is required', () => {
    expect(
      onlyAddsOptional(
        was,
        'getTranslations( site: string, group: string, options: { readonly contentVersion?: string }): Promise<X>',
      ),
    ).toBe(false)
  })
})

describe('breakingChanges', () => {
  it('finds none between a version and itself, nor in what a minor version may add', () => {
    const before = tool(object({ slug: { type: 'string' } }, ['slug']), outcomes('ok'))
    const after = {
      'mcp.json': {
        tools: [
          {
            name: 'get_entry',
            scopes: ['content:read'],
            input: object({ slug: { type: 'string' }, locale: { type: 'string' } }, ['slug']),
            output: outcomes('ok', 'not_found'),
          },
          { name: 'new_tool', scopes: ['content:write'], input: object({}), output: object({}) },
        ],
      },
      'exports.json': { '@hollware/core': { '.': { added: 'value' } } },
    }
    expect(breakingChanges(before, before)).toEqual([])
    expect(breakingChanges(before, after)).toEqual([])
  })

  it('takes a scope a token of the version before already implies as no break', () => {
    const asked = (scopes: string[]) => ({
      'mcp.json': {
        tools: [{ name: 'list_reviews', scopes, input: object({}), output: object({}) }],
      },
    })

    expect(breakingChanges(asked(['content:read']), asked(['review:read']))).toEqual([])
    expect(breakingChanges(asked(['content:read']), asked(['review:comment']))).toEqual([
      'mcp list_reviews: now asks for review:comment',
    ])
  })

  describe('the scopes a tool asks for, against what the candidate implies', () => {
    const snapshot = (scopes: string[], implies?: Record<string, string[]>) => ({
      'mcp.json': {
        tools: [{ name: 'set_menu', scopes, input: object({}), output: object({}) }],
        ...(implies === undefined ? {} : { implies }),
      },
    })
    const LEGACY = { 'content:read': ['review:read'], 'content:write': ['review:comment'] }
    const FINE = { ...LEGACY, 'content:write': ['review:comment', 'menus:manage'] }

    it('reads a snapshot with no implications as the two of the review scopes', () => {
      expect(
        breakingChanges(snapshot(['content:write']), snapshot(['menus:manage'], FINE)),
      ).toEqual([])
      expect(
        breakingChanges(snapshot(['content:write']), snapshot(['menus:manage'], LEGACY)),
      ).toEqual(['mcp set_menu: now asks for menus:manage'])
    })

    it('takes a candidate with no implications as one that drops the review scopes', () => {
      expect(breakingChanges(snapshot(['content:write']), snapshot(['menus:manage'], {}))).toEqual([
        'mcp implies: content:read no longer implies review:read',
        'mcp implies: content:write no longer implies review:comment',
        'mcp set_menu: now asks for menus:manage',
      ])
    })

    it('takes a new fine scope the broad one implies in the candidate as no break', () => {
      expect(
        breakingChanges(snapshot(['content:write'], LEGACY), snapshot(['menus:manage'], FINE)),
      ).toEqual([])
    })

    it('takes an implication the candidate drops as a break', () => {
      expect(
        breakingChanges(snapshot(['menus:manage'], FINE), snapshot(['menus:manage'], LEGACY)),
      ).toEqual(['mcp implies: content:write no longer implies menus:manage'])
    })
  })

  describe('alternatives of a union that no kind or outcome tells apart', () => {
    const links = (...variants: object[]) =>
      tool(object({ link: { anyOf: [{ anyOf: variants }, { type: 'null' }] } }), object({}))
    const entry = object({ entry: { type: 'string' } }, ['entry'])
    const path = object({ path: { type: 'string' } }, ['path'])
    const url = object({ url: { type: 'string' } }, ['url'])

    it('matches each with the one it agrees with, so a union equals itself and another order', () => {
      expect(breakingChanges(links(entry, path, url), links(entry, path, url))).toEqual([])
      expect(breakingChanges(links(entry, path, url), links(url, entry, path))).toEqual([])
    })

    it('reports an alternative it no longer takes', () => {
      expect(breakingChanges(links(entry, path, url), links(entry, url))).toEqual([
        'mcp get_entry input.link.entry: is now required',
        'mcp get_entry input.link.path: is refused',
      ])
    })
  })

  describe('a union of bare types, written as anyOf or as a list of types', () => {
    const after = (schema: object) => tool(object({ after: schema }), object({}))
    const union = after({ anyOf: [{ type: 'string' }, { type: 'null' }] })
    const list = after({ type: ['string', 'null'] })

    it('is the same either way', () => {
      expect([breakingChanges(union, list), breakingChanges(list, union)]).toEqual([[], []])
    })

    it('reports the type it no longer takes', () => {
      expect([
        breakingChanges(union, after({ type: ['string', 'number'] })),
        breakingChanges(list, after({ anyOf: [{ type: 'string' }, { type: 'number' }] })),
        breakingChanges(union, after({ type: 'string' })),
      ]).toEqual([
        ['mcp get_entry input.after: the null it took is refused'],
        ['mcp get_entry input.after: the null it took is refused'],
        ['mcp get_entry input.after: the null it took is refused'],
      ])
    })
  })

  describe('a profile of MCP at its own path', () => {
    const profile = (
      scopes: string[][],
      patches: Record<string, string[]>,
      reads: string[],
      input = object({ change: { type: 'string' } }, ['change']),
    ) => ({
      'mcp.json': {
        tools: [],
        implies: { 'content:write': ['entries:write'] },
        profiles: {
          '/mcp/editorial': {
            tools: [{ name: 'apply_change', scopes, input, output: object({}) }],
            patches: Object.fromEntries(
              Object.entries(patches).map(([kind, needs]) => [
                kind,
                { operation: kind, scopes: needs },
              ]),
            ),
            reads: Object.fromEntries(reads.map((kind) => [kind, kind])),
          },
        },
      },
    })
    const today = profile(
      [['entries:write'], ['menus:manage']],
      { section: ['entries:write'], menu: ['menus:manage'] },
      ['entry', 'menu'],
    )

    it('takes a new patch, read or alternative, and a scope the old one implies, as no break', () => {
      expect(
        breakingChanges(
          today,
          profile(
            [['content:write'], ['entries:write'], ['menus:manage']],
            { section: ['entries:write'], menu: ['menus:manage'], move: ['entries:write'] },
            ['entry', 'menu', 'assets'],
          ),
        ),
      ).toEqual([])
      expect(
        breakingChanges(profile([['content:write']], {}, []), profile([['entries:write']], {}, [])),
      ).toEqual([])
    })

    it('reports the profile, a tool, a patch or a read that goes, and a scope it now asks for', () => {
      expect(
        breakingChanges(today, {
          'mcp.json': { tools: [], implies: { 'content:write': ['entries:write'] } },
        }),
      ).toEqual(['mcp /mcp/editorial: the profile is gone'])
      expect(
        breakingChanges(
          today,
          profile(
            [['entries:write']],
            { section: ['entries:write', 'changesets:write'] },
            ['entry'],
            object({ change: { type: 'string' }, key: { type: 'string' } }, ['change', 'key']),
          ),
        ),
      ).toEqual([
        'mcp /mcp/editorial apply_change: no longer lets menus:manage in',
        'mcp /mcp/editorial apply_change input.key: is now required',
        'mcp /mcp/editorial patch section: now asks for changesets:write',
        'mcp /mcp/editorial patch menu: is gone',
        'mcp /mcp/editorial read menu: is gone',
      ])
      const gone = profile([], {}, [])
      gone['mcp.json'].profiles['/mcp/editorial'].tools = []
      expect(breakingChanges(today, gone)).toContain(
        'mcp /mcp/editorial apply_change: the tool is gone',
      )
    })
  })

  it('reports an input that gets stricter, and an answer that loses what it sent', () => {
    const before = tool(
      object({ slug: { type: 'string' }, view: { type: 'string', enum: ['head', 'published'] } }, [
        'slug',
      ]),
      object(
        {
          outcome: { type: 'string' },
          id: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
        },
        ['outcome', 'id'],
      ),
    )
    const after = tool(
      object(
        {
          slug: { type: 'string' },
          view: { type: 'string', enum: ['head'] },
          locale: { type: 'string' },
        },
        ['slug', 'locale'],
      ),
      object({ outcome: { type: 'string' }, id: { type: ['string', 'null'] } }, ['outcome']),
      ['content:read', 'content:write'],
    )

    expect(breakingChanges(before, after)).toEqual([
      'mcp get_entry: now asks for content:write',
      'mcp get_entry input.locale: is now required',
      'mcp get_entry input.view: no longer takes "published"',
      'mcp get_entry output.tags: is no longer sent',
      'mcp get_entry output.id: may now be missing',
      'mcp get_entry output.id: may now be null',
    ])
  })

  it('reports what goes: a tool, a path, an RPC or ops method, a flag, an export, an event kind, an agent field, a migration', () => {
    const before = {
      'mcp.json': { tools: [{ name: 'publish', scopes: [], input: {}, output: {} }] },
      'http.json': { paths: { '/v1/site': { get: { responses: {} } } } },
      'rpc.json': { describeSite: 'describeSite(site: string)', search: 'search(q: string)' },
      'ops.json': { fetch: 'fetch(request: Request)', ops: 'ops(name: string)' },
      'agents.json': object({ agent: { type: 'string' }, grant: { type: 'string' } }),
      'cli.json': {
        commands: ['init', 'export'],
        flags: { init: [{ site: { type: 'string' }, local: { type: 'boolean' } }] },
      },
      'exports.json': { '@hollware/core': { '.': { verifyWebhook: 'value', Shape: 'type' } } },
      'events.json': {
        oneOf: [
          object({ kind: { type: 'string', const: 'entry.published' } }),
          object({ kind: { type: 'string', const: 'site.changed' } }),
        ],
      },
      'migrations.json': { '0001_core.sql': 'aaa', '0002_append_only.sql': 'bbb' },
    }
    const after = {
      'mcp.json': { tools: [] },
      'http.json': { paths: {} },
      'rpc.json': { describeSite: 'describeSite(site: string, options?: object)' },
      'ops.json': { ops: 'ops(name: string, token: string)' },
      'agents.json': object({ agent: { type: 'string' } }),
      'cli.json': { commands: ['init'], flags: { init: [{ site: { type: 'string' } }] } },
      'exports.json': { '@hollware/core': { '.': { verifyWebhook: 'type' } } },
      'events.json': { oneOf: [object({ kind: { type: 'string', const: 'entry.published' } })] },
      'migrations.json': { '0001_core.sql': 'aaa', '0002_append_only.sql': 'ccc' },
    }

    expect(breakingChanges(before, after)).toEqual([
      'mcp publish: the tool is gone',
      'http GET /v1/site: is gone',
      'event: kind=site.changed is no longer sent',
      'agent.grant: is no longer sent',
      'rpc describeSite: its signature changed, from describeSite(site: string) to describeSite(site: string, options?: object)',
      'rpc search: is gone',
      'ops fetch: is gone',
      'ops ops: its signature changed, from ops(name: string) to ops(name: string, token: string)',
      'cli export: the command is gone',
      'cli init --local: the flag is gone',
      'exports @hollware/core . verifyWebhook: is a type now, no longer a value',
      'exports @hollware/core . Shape: is gone',
      'migration 0002_append_only.sql: it changed after it was published',
    ])
  })
})

describe('the public API checked in', () => {
  it('has no break against itself, in any of its files', () => {
    const root = join(import.meta.dirname, '..', 'api')
    const files = readdirSync(root).filter((file) => file.endsWith('.json'))
    const surface = Object.fromEntries(
      files.map((file): [string, Record<string, unknown>] => [
        file,
        JSON.parse(readFileSync(join(root, file), 'utf8')),
      ]),
    )

    expect(files.length).toBeGreaterThan(8)
    expect(breakingChanges(surface, surface)).toEqual([])
  })
})
