import { describe, expect, it } from 'vite-plus/test'
import { OPERATIONS } from '../../packages/core/src/operations/index.ts'
import { COMPACT_TOOLS } from '../../packages/server/src/mcp/compact/tools.ts'
import type { McpCall } from '../../packages/server/src/mcp/index.ts'
import {
  CLOCK,
  endpointWith,
  oauthPrincipal,
  rpc,
  SITE,
  STORE,
} from '../../packages/server/tests/mcp/support.ts'
import { exceptionValues, MCP_DIRECTORY } from '../guards/exceptions.ts'
import {
  checkMcpDirectory,
  type Hint,
  type McpSurface,
  type ToolEffect,
} from '../guards/mcp-directory.ts'
import { describeViolations } from '../guards/types.ts'

const MAX_BYTES = 2048

const HINTS: Readonly<Record<string, Readonly<Partial<Record<Hint, boolean>>>>> = {
  '/mcp connect_analytics': { openWorldHint: true },
  '/mcp content_stats': { openWorldHint: true },
  '/mcp upload_asset': { openWorldHint: true },
  '/mcp/editorial upload_asset': { openWorldHint: true },
  '/mcp/editorial apply_change': { idempotentHint: true },
}

const REFERENCES: Readonly<Record<string, readonly string[]>> = {
  '/mcp/editorial instructions': ['set_block_type', 'migrate_blocks'],
  '/mcp/editorial description:commit_change': ['request_review'],
  '/mcp/editorial description:get_change': ['get_changeset'],
  '/mcp/editorial description:read_site': ['get_entry', 'list_entries', 'list_changesets'],
}

const RANK: readonly ToolEffect[] = ['read', 'edit', 'write', 'destructive']

const EFFECTS: Readonly<Record<string, ToolEffect>> = Object.fromEntries(
  OPERATIONS.map((operation) => [operation.name, operation.effect]),
)

const strongest = (effects: readonly ToolEffect[]): ToolEffect =>
  RANK[Math.max(...effects.map((effect) => RANK.indexOf(effect)))] ?? 'destructive'

const EDITORIAL_EFFECTS: Readonly<Record<string, ToolEffect>> = Object.fromEntries(
  COMPACT_TOOLS.map((tool) => [
    tool.name,
    strongest(tool.operations.map((name) => EFFECTS[name] ?? 'destructive')),
  ]),
)

const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.flatMap((item) =>
        typeof item === 'object' && item !== null ? [Object.fromEntries(Object.entries(item))] : [],
      )
    : []

const promptText = (result: Record<string, unknown>): string =>
  records(result['messages'])
    .map((message) => {
      const content = message['content']
      return typeof content === 'object' && content !== null ? Reflect.get(content, 'text') : ''
    })
    .filter((part): part is string => typeof part === 'string')
    .join('\n')

async function surface(path: string, profile: McpCall['profile']): Promise<McpSurface> {
  const { endpoint } = endpointWith()
  const call: McpCall = {
    principal: oauthPrincipal(),
    requestId: 'req_directory',
    profile,
    context: { site: SITE, store: STORE, clock: CLOCK, receipts: true },
  }
  const initialized = await rpc(
    endpoint,
    'legacy',
    'initialize',
    {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'directory', version: '0.0.0' },
    },
    { call },
  )
  const tools = await rpc(endpoint, 'modern', 'tools/list', {}, { call })
  const listed = await rpc(endpoint, 'modern', 'prompts/list', {}, { call })
  const prompts = await Promise.all(
    records(listed.result['prompts']).map(async (prompt) => {
      const name = String(prompt['name'])
      const got = await rpc(endpoint, 'modern', 'prompts/get', { name, arguments: {} }, { call })
      return { name, text: `${String(prompt['description'])}\n${promptText(got.result)}` }
    }),
  )
  return {
    path,
    instructions: String(initialized.result['instructions']),
    tools: records(tools.result['tools']),
    prompts,
    effects: profile === 'editorial' ? EDITORIAL_EFFECTS : EFFECTS,
  }
}

describe('the MCP directory', () => {
  it('each surface lists titled tools with every hint as its effect has it, says what they answer, in few bytes, and names no tool it does not list, but MCP_DIRECTORY', async () => {
    const surfaces = [await surface('/mcp', 'full'), await surface('/mcp/editorial', 'editorial')]
    expect(surfaces.map((each) => each.tools.length)).toEqual([OPERATIONS.length, 9])
    expect(surfaces.map((each) => each.prompts.map((prompt) => prompt.name))).toEqual([
      ['refresh_content'],
      [],
    ])
    expect(surfaces[0]?.prompts[0]?.text).toContain('Call content_stats with days: 30')
    expect(EDITORIAL_EFFECTS).toEqual({
      apply_change: 'write',
      check_change: 'read',
      commit_change: 'write',
      describe_site: 'read',
      get_change: 'read',
      open_change: 'write',
      read_site: 'read',
      search: 'read',
      upload_asset: 'write',
    })
    expect(
      describeViolations(
        checkMcpDirectory({
          surfaces,
          maxBytes: MAX_BYTES,
          hints: HINTS,
          references: REFERENCES,
          listed: exceptionValues(MCP_DIRECTORY),
        }),
      ),
    ).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    const READ = {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    }
    const OUTPUT = {
      type: 'object',
      properties: {
        entry: { type: 'object', properties: { slug: { type: 'string' } } },
        nextCursor: { type: 'string' },
        releases: { type: 'array' },
        outcome: { type: 'string', enum: ['ok', 'not_found'] },
      },
    }
    const tool = (name: string, overrides: Record<string, unknown> = {}) => ({
      name,
      title: `Title of ${name}`,
      description: 'Gets the entry of the site.',
      annotations: READ,
      inputSchema: { type: 'object' },
      outputSchema: OUTPUT,
      ...overrides,
    })
    const surfaceOf = (overrides: Partial<McpSurface> = {}): McpSurface => ({
      path: '/mcp',
      instructions: 'Call get_entry first.',
      tools: [tool('get_entry')],
      prompts: [],
      effects: { get_entry: 'read' },
      ...overrides,
    })
    const check = (
      surfaces: McpSurface[],
      listed: string[] = [],
      maxBytes = 64,
      hints: Readonly<Record<string, Readonly<Partial<Record<Hint, boolean>>>>> = {},
      references: Readonly<Record<string, readonly string[]>> = {},
    ) => checkMcpDirectory({ surfaces, maxBytes, hints, references, listed })
    const messages = (surfaces: McpSurface[], listed: string[] = []) =>
      check(surfaces, listed, 1024).map((violation) => `${violation.rule} ${violation.message}`)

    it('accepts a titled tool with its four hints, that says what it gets, named by the instructions', () => {
      expect(check([surfaceOf()])).toEqual([])
    })

    it('reports a description, instructions and a prompt over the cap, in bytes', () => {
      expect(
        check([
          surfaceOf({
            instructions: 'Call get_entry. ' + 'é'.repeat(30),
            tools: [tool('get_entry', { description: `Gets the entry ${'ü'.repeat(25)}.` })],
            prompts: [{ name: 'refresh', text: `Call get_entry. ${'ö'.repeat(25)}` }],
          }),
        ]),
      ).toEqual([
        {
          rule: 'mcp-directory/size',
          file: '/mcp',
          message:
            'instructions: the instructions take 76 bytes, over 64: a client may cut them, so say less or move detail into the tools',
        },
        {
          rule: 'mcp-directory/size',
          file: '/mcp',
          message: 'get_entry: the description takes 66 bytes, over 64: a client may cut it',
        },
        {
          rule: 'mcp-directory/size',
          file: '/mcp',
          message: 'prompt:refresh: the prompt takes 66 bytes, over 64: a client may cut it',
        },
      ])
    })

    it('holds instructions over the cap to the bytes MCP_DIRECTORY records, and asks to lower them when they shrink', () => {
      const over = (filler: number) =>
        surfaceOf({ instructions: `Call get_entry. ${'x'.repeat(filler)}` })
      expect(check([over(60)], ['/mcp size instructions ≤76'])).toEqual([])
      expect(check([over(61)], ['/mcp size instructions ≤76'])).toEqual([
        {
          rule: 'mcp-directory/size',
          file: '/mcp',
          message:
            'instructions: the instructions take 77 bytes, over 64: a client may cut them, so say less or move detail into the tools, over the 76 bytes MCP_DIRECTORY allows',
        },
      ])
      expect(check([over(59)], ['/mcp size instructions ≤76'])).toEqual([
        {
          rule: 'mcp-directory/stale-exception',
          file: 'tests/guards/exceptions.ts',
          message:
            'MCP_DIRECTORY: "/mcp size instructions" takes 75 bytes, not 76: lower its bytes to 75',
        },
      ])
    })

    it('reports a tool with no title, or a hint that is not a boolean', () => {
      expect(
        check([
          surfaceOf({
            tools: [
              tool('get_entry', {
                title: ' ',
                annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: 'yes' },
              }),
            ],
          }),
        ]),
      ).toEqual([
        {
          rule: 'mcp-directory/title',
          file: '/mcp',
          message: 'get_entry: has no title for a person to read',
        },
        {
          rule: 'mcp-directory/hint',
          file: '/mcp',
          message:
            'get_entry idempotentHint: does not say idempotentHint as a boolean, and its effect is read: it must be true',
        },
        {
          rule: 'mcp-directory/hint',
          file: '/mcp',
          message:
            'get_entry openWorldHint: does not say openWorldHint as a boolean, and its effect is read: it must be false',
        },
      ])
    })

    it('reports each of the four hints that disagrees with the effect, one by one', () => {
      const flipped = (effect: ToolEffect, annotations: Record<string, boolean>, hint: string) =>
        check([
          surfaceOf({
            instructions: '',
            tools: [tool('t', { annotations: { ...annotations, [hint]: !annotations[hint] } })],
            effects: { t: effect },
          }),
        ]).map((violation) => violation.message)
      const expected: Record<ToolEffect, Record<string, boolean>> = {
        read: READ,
        edit: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        write: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
        destructive: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
      }
      for (const effect of ['read', 'edit', 'write', 'destructive'] as const) {
        const annotations = expected[effect]
        expect(
          check([
            surfaceOf({
              instructions: '',
              tools: [tool('t', { annotations })],
              effects: { t: effect },
            }),
          ]),
        ).toEqual([])
        for (const hint of Object.keys(annotations)) {
          expect(flipped(effect, annotations, hint), `${effect} ${hint}`).toEqual([
            `t ${hint}: its effect is ${effect}, so ${hint} must be ${annotations[hint]}`,
          ])
        }
      }
    })

    it('holds a tool to the hints set for it, and reports hints set for no tool', () => {
      const analytics = surfaceOf({
        instructions: '',
        tools: [tool('stats', { annotations: { ...READ, openWorldHint: true } })],
        effects: { stats: 'read' },
      })
      expect(check([analytics], [], 64, { '/mcp stats': { openWorldHint: true } })).toEqual([])
      expect(check([analytics]).map((violation) => violation.message)).toEqual([
        'stats openWorldHint: its effect is read, so openWorldHint must be false',
      ])
      expect(
        check([analytics], [], 64, {
          '/mcp stats': { openWorldHint: true },
          '/mcp/editorial stats': { idempotentHint: true },
        }),
      ).toEqual([
        {
          rule: 'mcp-directory/stale-hint',
          file: '/mcp/editorial',
          message: '/mcp/editorial stats: the hints set for it name no tool of that surface',
        },
      ])
    })

    it('reports a tool with no effect to hold its hints to', () => {
      expect(
        check([surfaceOf({ instructions: '', tools: [tool('mystery')], effects: {} })]),
      ).toEqual([
        {
          rule: 'mcp-directory/effect',
          file: '/mcp',
          message: 'mystery: has no effect to hold its hints to',
        },
      ])
    })

    it('accepts a description that names what the tool answers, each way it may', () => {
      const said = [
        'Publishes it and answers the entry.',
        'Answers not_found when there is none.',
        'Publishes it. Returns the entries, and the next cursor.',
        'Lists the entries.',
        'The entry, newest first.',
        'Makes an entry.',
        'Answers the release it made.',
        'A ChangeSet that is not open answers not_found.',
        'Never returns the draft, but returns the published entry.',
      ]
      for (const description of said) {
        expect(
          check([surfaceOf({ tools: [tool('get_entry', { description })] })]),
          description,
        ).toEqual([])
      }
    })

    it('reports a description that does not say what the tool answers, or names nothing of it', () => {
      const silent =
        'the description does not say what the tool answers: say it with "answers" or "returns", or start with what it gets'
      const empty =
        'the description says it answers, but names nothing of what it answers: name a field or an outcome of its outputSchema'
      const cases: [string, string][] = [
        ['Publishes the entry.', silent],
        ['The.', empty],
        ['Makes changes.', empty],
        ['Returns.', empty],
        ['Answers it at once.', empty],
        ['Never returns the entry.', silent],
        ['It does not answer the entry, and answers nothing of it.', silent],
        ['Returns no entry.', silent],
      ]
      for (const [description, message] of cases) {
        expect(
          check([surfaceOf({ tools: [tool('get_entry', { description })] })]),
          description,
        ).toEqual([
          { rule: 'mcp-directory/returns', file: '/mcp', message: `get_entry: ${message}` },
        ])
      }
    })

    it('accepts a tool that answers as another tool of its surface does, with its outputSchema or a part of it', () => {
      const listing = tool('list_entry', { description: 'Lists the entries.' })
      const surface = (description: string, outputSchema: unknown) =>
        surfaceOf({
          tools: [tool('get_entry', { description, outputSchema }), listing],
          effects: { get_entry: 'read', list_entry: 'read' },
        })
      const part = {
        type: 'object',
        properties: {
          outcome: { type: 'string', enum: ['ok', 'gone'], description: 'Other words.' },
        },
      }
      expect(check([surface('Reads it, and answers as list_entry does.', OUTPUT)])).toEqual([])
      expect(
        check([surface('Reads it, and answers as list_entry does, or gone.', part)], [], 1024),
      ).toEqual([])
    })

    it('reports a tool that answers as itself, as a tool of no surface or of another, with another outputSchema, or in a cycle', () => {
      const delegating = (tools: Record<string, unknown>[], path = '/mcp') =>
        messages([
          surfaceOf({
            path,
            instructions: '',
            tools,
            effects: Object.fromEntries(tools.map((each) => [String(each['name']), 'read'])),
          }),
          surfaceOf({
            path: '/other',
            instructions: '',
            tools: [tool('get_menu')],
            effects: { get_menu: 'read' },
          }),
        ])
      expect(
        delegating([
          tool('get_entry', { description: 'Reads it, and answers as get_entry does.' }),
        ]),
      ).toEqual([
        'mcp-directory/delegates get_entry: the description answers as the tool itself does, which says nothing: name a field or an outcome of its outputSchema',
      ])
      expect(
        delegating([
          tool('get_entry', { description: 'Reads it, and answers as frobnicate does.' }),
          tool('list_entry', { description: 'Reads it, and answers as get_menu does.' }),
        ]),
      ).toEqual([
        'mcp-directory/delegates get_entry: the description answers as frobnicate does, but /mcp lists no frobnicate: an agent here cannot read what it answers',
        'mcp-directory/returns get_entry: the description says it answers, but names nothing of what it answers: name a field or an outcome of its outputSchema',
        'mcp-directory/delegates list_entry: the description answers as get_menu does, but /mcp lists no get_menu: an agent here cannot read what it answers',
        'mcp-directory/returns list_entry: the description says it answers, but names nothing of what it answers: name a field or an outcome of its outputSchema',
        'mcp-directory/unlisted description:list_entry get_menu: the description of list_entry names get_menu as a tool, but /mcp lists no such tool',
      ])
      expect(
        delegating([
          tool('get_entry', {
            description: 'Reads it, and answers as list_entry does, or gone.',
            outputSchema: { type: 'object', properties: { outcome: { enum: ['gone', 'lost'] } } },
          }),
          tool('list_entry', {
            description: 'Lists the entries, or gone.',
            outputSchema: { type: 'object', properties: { outcome: { enum: ['gone'] } } },
          }),
        ]),
      ).toEqual([
        'mcp-directory/delegates get_entry: the description answers as list_entry does, but its outputSchema is neither that of list_entry nor a part of it whose other outcomes it names',
      ])
      expect(
        delegating([
          tool('get_entry', {
            description: 'Reads it, and answers as list_entry does, or gone.',
            outputSchema: {
              type: 'object',
              properties: { outcome: { enum: ['gone'] } },
              required: ['outcome'],
            },
          }),
          tool('list_entry', {
            description: 'Lists the entries, or gone.',
            outputSchema: {
              type: 'object',
              properties: { outcome: { enum: ['gone'] } },
              required: [],
            },
          }),
        ]),
      ).toEqual([
        'mcp-directory/delegates get_entry: the description answers as list_entry does, but its outputSchema is neither that of list_entry nor a part of it whose other outcomes it names',
      ])
      expect(
        delegating([
          tool('get_entry', { description: 'Reads it, and answers as list_entry does.' }),
          tool('list_entry', { description: 'Reads it, and answers as get_entry does.' }),
        ]),
      ).toEqual([
        'mcp-directory/delegates get_entry: the description answers as list_entry does, and get_entry answers as list_entry answers as get_entry does: a cycle names nothing',
        'mcp-directory/returns get_entry: the description says it answers, but names nothing of what it answers: name a field or an outcome of its outputSchema',
        'mcp-directory/delegates list_entry: the description answers as get_entry does, and list_entry answers as get_entry answers as list_entry does: a cycle names nothing',
        'mcp-directory/returns list_entry: the description says it answers, but names nothing of what it answers: name a field or an outcome of its outputSchema',
      ])
    })

    it('reports a name or a title listed twice on one surface', () => {
      expect(
        check([
          surfaceOf({
            tools: [
              tool('get_entry'),
              tool('get_entry'),
              tool('get_menu', { title: 'Title of get_entry' }),
            ],
            effects: { get_entry: 'read', get_menu: 'read' },
          }),
        ]).map((violation) => violation.message),
      ).toEqual([
        'get_entry: the name get_entry is listed 2 times',
        'Title of get_entry: the title "Title of get_entry" is listed 3 times',
      ])
    })

    it('reports each tool the texts call that the surface does not list: removed, mistyped, of one word, or an enum value', () => {
      const full = surfaceOf({
        tools: [
          tool('get_entry'),
          tool('publish'),
          tool('get_menu'),
          tool('search'),
          tool('validate'),
        ],
        effects: {
          get_entry: 'read',
          publish: 'read',
          get_menu: 'read',
          search: 'read',
          validate: 'read',
        },
      })
      const editorial = surfaceOf({
        path: '/mcp/editorial',
        instructions: [
          'Call get_entry first.',
          'Call get_entri.',
          'Call publish.',
          'Call frobnicate.',
          'Invoke set_menu.',
          'Then use `get_menu`, and run move_entry.',
          'search finds entries.',
          'A `validate` step comes last.',
        ].join(' '),
        tools: [
          tool('get_entry', { inputSchema: { properties: { kind: { enum: ['set_menu'] } } } }),
        ],
        prompts: [
          {
            name: 'refresh',
            text: '1. Call get_entry.\n2. Then call get_menu, then call get_menu.',
          },
        ],
      })
      expect(messages([full, editorial])).toEqual([
        'mcp-directory/unlisted instructions get_entri: the instructions name get_entri as a tool, but /mcp/editorial lists no such tool',
        'mcp-directory/unlisted instructions publish: the instructions name publish as a tool, but /mcp/editorial lists no such tool',
        'mcp-directory/unlisted instructions frobnicate: the instructions name frobnicate as a tool, but /mcp/editorial lists no such tool',
        'mcp-directory/unlisted instructions set_menu: the instructions name set_menu as a tool, but /mcp/editorial lists no such tool',
        'mcp-directory/unlisted instructions get_menu: the instructions name get_menu as a tool, but /mcp/editorial lists no such tool',
        'mcp-directory/unlisted instructions move_entry: the instructions name move_entry as a tool, but /mcp/editorial lists no such tool',
        'mcp-directory/unlisted instructions validate: the instructions name validate as a tool, but /mcp/editorial lists no such tool',
        'mcp-directory/unlisted instructions search: the instructions name search as a tool, but /mcp/editorial lists no such tool',
        'mcp-directory/unlisted prompt:refresh get_menu: the prompt refresh names get_menu as a tool, but /mcp/editorial lists no such tool',
        'mcp-directory/unlisted prompt:refresh get_menu: the prompt refresh names get_menu as a tool, but /mcp/editorial lists no such tool',
      ])
    })

    it('reports a call anywhere in a sentence, in the instructions, a prompt or a description', () => {
      const editorial = surfaceOf({
        path: '/mcp/editorial',
        instructions:
          'Read the site, and then call `frobnicate` once; if it fails, invoke get_entri.',
        tools: [
          tool('get_entry', {
            description: 'Gets the entry. When it is stale, it is best to use `refresh_entry`.',
          }),
        ],
        prompts: [{ name: 'refresh', text: 'Read the entry, then call publish.' }],
      })
      const full = surfaceOf({
        tools: [tool('get_entry'), tool('publish')],
        effects: { get_entry: 'read', publish: 'read' },
      })
      expect(messages([full, editorial])).toEqual([
        'mcp-directory/unlisted instructions frobnicate: the instructions name frobnicate as a tool, but /mcp/editorial lists no such tool',
        'mcp-directory/unlisted instructions get_entri: the instructions name get_entri as a tool, but /mcp/editorial lists no such tool',
        'mcp-directory/unlisted prompt:refresh publish: the prompt refresh names publish as a tool, but /mcp/editorial lists no such tool',
        'mcp-directory/unlisted description:get_entry refresh_entry: the description of get_entry names refresh_entry as a tool, but /mcp/editorial lists no such tool',
      ])
    })

    it('accepts the tools of another surface a text names on purpose, and reports a reference that holds no longer', () => {
      const full = surfaceOf({
        tools: [tool('get_entry'), tool('publish')],
        effects: { get_entry: 'read', publish: 'read' },
      })
      const editorial = surfaceOf({
        path: '/mcp/editorial',
        instructions: 'Publish on /mcp with `publish`.',
        tools: [tool('get_menu', { description: 'Gets the entry, as get_entry reads it.' })],
        effects: { get_menu: 'read' },
      })
      const references = (map: Record<string, readonly string[]>) =>
        check([full, editorial], [], 1024, {}, map).map(
          (violation) => `${violation.rule} ${violation.message}`,
        )
      expect(
        references({
          '/mcp/editorial instructions': ['publish'],
          '/mcp/editorial description:get_menu': ['get_entry'],
        }),
      ).toEqual([])
      expect(
        references({
          '/mcp/editorial instructions': ['publish', 'validate'],
          '/mcp/editorial description:get_menu': ['get_entry', 'get_menu'],
          '/mcp instructions': ['get_entry'],
        }),
      ).toEqual([
        'mcp-directory/stale-reference instructions get_entry: get_entry is set as a tool of another surface, but /mcp lists it itself: remove it from the references',
        'mcp-directory/stale-reference instructions validate: validate is set as a tool of another surface, but no surface lists it: remove it from the references',
        'mcp-directory/stale-reference description:get_menu get_menu: get_menu is set as a tool of another surface, but /mcp/editorial lists it itself: remove it from the references',
      ])
      expect(
        references({ '/mcp/editorial instructions': ['get_entry'] }).filter((line) =>
          line.includes('stale-reference'),
        ),
      ).toEqual([
        'mcp-directory/stale-reference instructions get_entry: the instructions name get_entry no longer: remove it from the references, so they only shrink',
      ])
      expect(
        references({
          '/mcp/editorial instructions': ['publish'],
          '/mcp/editorial description:get_menu': ['get_entry'],
          '/mcp/editorial description:gone': ['get_entry'],
        }),
      ).toEqual([
        'mcp-directory/stale-reference /mcp/editorial description:gone: no text of that name is listed any longer: remove it from the references',
      ])
    })

    it('accepts a value of the schemas named in prose, and words that only look like calls', () => {
      const editorial = surfaceOf({
        path: '/mcp/editorial',
        instructions: [
          'Call get_entry first: a set_menu patch writes a menu, and not_found means none.',
          'Use it once; a tool call carries a little; publish your work when asked.',
          'get_entry reads one entry. Use site_id for the site, and run set_menu as a patch.',
          'An outcome of needs_acknowledgement asks again.',
        ].join(' '),
        tools: [
          tool('get_entry', {
            inputSchema: { properties: { site_id: {}, kind: { enum: ['set_menu'] } } },
          }),
        ],
      })
      expect(check([editorial], [], 1024)).toEqual([])
    })

    it('counts what MCP_DIRECTORY allows, and reports a listed finding that holds no longer or less often', () => {
      const twice = surfaceOf({ instructions: 'Call get_menu, and call get_menu.' })
      const once = surfaceOf({ instructions: 'Call get_menu.' })
      const key = '/mcp unlisted instructions get_menu'
      expect(check([twice], [`${key} ×2`])).toEqual([])
      expect(messages([twice], [`${key} ×1`])).toEqual([
        'mcp-directory/unlisted instructions get_menu: the instructions name get_menu as a tool, but /mcp lists no such tool, more often than the 1 times MCP_DIRECTORY allows',
      ])
      expect(messages([once], [`${key} ×2`])).toEqual([
        `mcp-directory/stale-exception MCP_DIRECTORY: "${key}" holds 1 times, not 2: lower its count to 1`,
      ])
      expect(messages([surfaceOf()], [`${key} ×1`, key])).toEqual([
        `mcp-directory/stale-exception MCP_DIRECTORY: "${key}" says neither how many times it holds nor up to how many bytes: end it with ×<count> or ≤<bytes>`,
        `mcp-directory/stale-exception MCP_DIRECTORY: "${key}" holds no longer: remove it, so the list only shrinks`,
      ])
    })

    it('holds a size only to bytes and any other finding only to a count, and each key once', () => {
      const twice = surfaceOf({ instructions: 'Call get_menu, and call get_menu.' })
      expect(
        messages(
          [twice],
          [
            '/mcp size instructions ×1',
            '/mcp unlisted instructions get_menu ≤100',
            '/mcp unlisted instructions get_menu ×1',
            '/mcp  unlisted instructions   get_menu ×1',
          ],
        ),
      ).toEqual([
        'mcp-directory/stale-exception MCP_DIRECTORY: "/mcp size instructions ×1" holds a size to a count: end it with ≤<bytes>',
        'mcp-directory/stale-exception MCP_DIRECTORY: "/mcp unlisted instructions get_menu ≤100" holds a finding to bytes: end it with ×<count>',
        'mcp-directory/stale-exception MCP_DIRECTORY: "/mcp unlisted instructions get_menu" is listed twice: keep one entry',
        'mcp-directory/unlisted instructions get_menu: the instructions name get_menu as a tool, but /mcp lists no such tool, more often than the 1 times MCP_DIRECTORY allows',
      ])
    })
  })
})
