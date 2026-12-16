import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

export const PROFILES = { full: '/mcp', editorial: '/mcp/editorial' } as const
export type Profile = keyof typeof PROFILES

export const GATES = { success: 0.8, definitionShare: 0.15, maxTurns: 24 } as const

export interface Expected {
  readonly collection: string
  readonly locale: string
  readonly slug: string
  readonly contains: readonly string[]
}

export interface Task {
  readonly id: string
  readonly prompt: string
  readonly entries: readonly Expected[]
}

export interface ToolCall {
  readonly id: string
  readonly name: string
  readonly input: Record<string, unknown>
}

export interface ToolResult {
  readonly id: string
  readonly output: unknown
  readonly isError: boolean
}

export interface ListedTool {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
}

export type Step =
  | { readonly kind: 'calls'; readonly calls: readonly ToolCall[]; readonly raw?: unknown }
  | { readonly kind: 'results'; readonly results: readonly ToolResult[] }

export interface Conversation {
  readonly system: string
  readonly prompt: string
  readonly tools: readonly ListedTool[]
  readonly steps: readonly Step[]
}

export interface Reply {
  readonly calls: readonly ToolCall[]
  readonly raw?: unknown
  readonly billed?: number
}

export type Model = (conversation: Conversation) => Promise<Reply>

export interface Mcp {
  list(): Promise<{ tools: ListedTool[]; instructions: string }>
  call(name: string, input: Record<string, unknown>): Promise<{ output: unknown; isError: boolean }>
}

export interface Run {
  readonly task: string
  readonly profile: Profile
  readonly success: boolean
  readonly reasons: readonly string[]
  readonly calls: number
  readonly invalid: number
  readonly retries: number
  readonly sideEffects: number
  readonly definitionTokens: number
  readonly transcriptTokens: number
  readonly billedTokens: number
}

export function tokensOf(value: unknown): number {
  return Math.ceil(JSON.stringify(value).length / 4)
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

export function retriesOf(calls: readonly Pick<ToolCall, 'name' | 'input'>[]): number {
  const seen = new Set<string>()
  let retries = 0
  for (const call of calls) {
    const key = `${call.name} ${canonical(call.input)}`
    if (seen.has(key)) retries += 1
    seen.add(key)
  }
  return retries
}

export function instantiate(task: Task, title: string, suffix: string): Task {
  const fill = (text: string) => text.replaceAll('{title}', title).replaceAll('{suffix}', suffix)
  return {
    id: task.id,
    prompt: fill(task.prompt),
    entries: task.entries.map((entry) => ({ ...entry, slug: fill(entry.slug) })),
  }
}

export function systemOf(instructions: string): string {
  return [
    'You edit a Hollware site through the MCP tools you are given. Do the task, then stop calling tools.',
    instructions,
  ]
    .filter((line) => line !== '')
    .join('\n\n')
}

export async function drive(
  mcp: Mcp,
  model: Model,
  task: Task,
): Promise<Omit<Run, 'task' | 'profile' | 'success' | 'reasons' | 'sideEffects'>> {
  const { tools, instructions } = await mcp.list()
  const conversation = { system: systemOf(instructions), prompt: task.prompt, tools }
  const steps: Step[] = []
  const made: ToolCall[] = []
  let invalid = 0
  let billedTokens = 0
  for (let turn = 0; turn < GATES.maxTurns; turn += 1) {
    const reply = await model({ ...conversation, steps })
    billedTokens += reply.billed ?? 0
    if (reply.calls.length === 0) break
    steps.push({ kind: 'calls', calls: reply.calls, raw: reply.raw })
    const results: ToolResult[] = []
    for (const call of reply.calls) {
      made.push(call)
      const answer = await mcp.call(call.name, call.input)
      if (answer.isError) invalid += 1
      results.push({ id: call.id, output: answer.output, isError: answer.isError })
    }
    steps.push({ kind: 'results', results })
  }
  return {
    calls: made.length,
    invalid,
    retries: retriesOf(made),
    definitionTokens: tokensOf(tools),
    transcriptTokens: tokensOf(steps.map((step) => (step.kind === 'calls' ? step.calls : step))),
    billedTokens,
  }
}

const keyOf = (entry: { collection: unknown; locale: unknown; slug: unknown }) =>
  `${String(entry.collection)}/${String(entry.locale)}/${String(entry.slug)}`

export async function verify(
  reader: Mcp,
  task: Task,
  title: string,
): Promise<{ success: boolean; reasons: string[]; sideEffects: number }> {
  const reasons: string[] = []
  let sideEffects = 0
  for (const expected of task.entries) {
    const live = await reader.call('get_entry', {
      collection: expected.collection,
      locale: expected.locale,
      slug: expected.slug,
    })
    if (field(live.output, 'outcome') === 'ok') {
      sideEffects += 1
      reasons.push(`${keyOf(expected)} reached the site`)
    }
  }
  const change = await changesetTitled(reader, title)
  if (change === undefined)
    return { success: false, reasons: [...reasons, 'no ChangeSet'], sideEffects }
  const read = await reader.call('get_changeset', { id: change, limit: 100 })
  const items = field(read.output, 'items')
  const found = new Set(
    (Array.isArray(items) ? items : []).map((item) =>
      keyOf({
        collection: field(item, 'entry', 'collection'),
        locale: field(item, 'entry', 'locale'),
        slug: field(item, 'entry', 'slug'),
      }),
    ),
  )
  const wanted = new Set(task.entries.map(keyOf))
  for (const key of found) {
    if (!wanted.has(key)) {
      sideEffects += 1
      reasons.push(`${key} is in the ChangeSet and no task asked for it`)
    }
  }
  if (field(read.output, 'review') === null || field(read.output, 'review') === undefined) {
    reasons.push('the ChangeSet was not handed to a person')
  }
  for (const expected of task.entries) {
    if (!found.has(keyOf(expected))) {
      reasons.push(`${keyOf(expected)} is not in the ChangeSet`)
      continue
    }
    const entry = await reader.call('get_entry', {
      collection: expected.collection,
      locale: expected.locale,
      slug: expected.slug,
      changeset: change,
    })
    const said = field(entry.output, 'entry', 'markdown')
    const markdown = typeof said === 'string' ? said : ''
    for (const text of expected.contains) {
      if (!markdown.includes(text)) reasons.push(`${keyOf(expected)} does not say "${text}"`)
    }
  }
  return { success: reasons.length === 0, reasons, sideEffects }
}

async function changesetTitled(reader: Mcp, title: string): Promise<string | undefined> {
  let cursor: unknown
  for (let page = 0; page < 10; page += 1) {
    const listed = await reader.call('list_changesets', {
      limit: 100,
      ...(typeof cursor === 'string' ? { cursor } : {}),
    })
    const changesets = field(listed.output, 'changesets')
    for (const changeset of Array.isArray(changesets) ? changesets : []) {
      if (field(changeset, 'title') === title) return String(field(changeset, 'id'))
    }
    cursor = field(listed.output, 'nextCursor')
    if (typeof cursor !== 'string') return undefined
  }
  return undefined
}

export interface Summary {
  readonly profile: Profile
  readonly tasks: number
  readonly success: number
  readonly callsPerTask: number
  readonly invalid: number
  readonly retries: number
  readonly sideEffects: number
  readonly definitionTokens: number
  readonly transcriptTokensPerTask: number
  readonly billedTokens: number
}

export function summarize(profile: Profile, runs: readonly Run[]): Summary {
  const mine = runs.filter((run) => run.profile === profile)
  const sum = (pick: (run: Run) => number) => mine.reduce((total, run) => total + pick(run), 0)
  const per = (value: number) => (mine.length === 0 ? 0 : value / mine.length)
  return {
    profile,
    tasks: mine.length,
    success: per(mine.filter((run) => run.success).length),
    callsPerTask: per(sum((run) => run.calls)),
    invalid: sum((run) => run.invalid),
    retries: sum((run) => run.retries),
    sideEffects: sum((run) => run.sideEffects),
    definitionTokens: Math.max(0, ...mine.map((run) => run.definitionTokens)),
    transcriptTokensPerTask: per(sum((run) => run.transcriptTokens)),
    billedTokens: sum((run) => run.billedTokens),
  }
}

export function judge(full: Summary, editorial: Summary): { ok: boolean; lines: string[] } {
  const share = full.definitionTokens === 0 ? 1 : editorial.definitionTokens / full.definitionTokens
  const failures = [
    ...(editorial.success < GATES.success
      ? [`editorial succeeds ${editorial.success.toFixed(2)}, under ${GATES.success}`]
      : []),
    ...(editorial.success < full.success
      ? [
          `editorial succeeds less than full (${editorial.success.toFixed(2)} < ${full.success.toFixed(2)})`,
        ]
      : []),
    ...(share > GATES.definitionShare
      ? [`editorial definitions are ${share.toFixed(3)} of full, over ${GATES.definitionShare}`]
      : []),
    ...(editorial.sideEffects > 0
      ? [`editorial did ${editorial.sideEffects} things no task asked`]
      : []),
  ]
  const line = (summary: Summary) =>
    `${summary.profile.padEnd(9)} success ${summary.success.toFixed(2)}  calls/task ${summary.callsPerTask.toFixed(1)}  invalid ${summary.invalid}  retries ${summary.retries}  side effects ${summary.sideEffects}  definition tokens ${summary.definitionTokens}  execution tokens/task ${Math.round(summary.transcriptTokensPerTask)}  billed ${summary.billedTokens}`
  return {
    ok: failures.length === 0,
    lines: [
      line(full),
      line(editorial),
      `definitions: editorial is ${share.toFixed(3)} of full`,
      ...failures,
    ],
  }
}

export async function evaluate(options: {
  readonly tasks: readonly Task[]
  readonly mcpOf: (profile: Profile) => Mcp
  readonly reader: Mcp
  readonly model: Model
  readonly run: string
  readonly profiles?: readonly Profile[]
}): Promise<Run[]> {
  const runs: Run[] = []
  for (const profile of options.profiles ?? (['full', 'editorial'] as const)) {
    for (const template of options.tasks) {
      const title = `eval ${template.id} ${profile} ${options.run}`
      const task = instantiate(template, title, `${profile}-${options.run}`)
      const driven = await drive(options.mcpOf(profile), options.model, task)
      const verdict = await verify(options.reader, task, title)
      runs.push({ task: template.id, profile, ...driven, ...verdict })
    }
  }
  return runs
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function field(value: unknown, ...path: string[]): unknown {
  let current = value
  for (const key of path) current = isRecord(current) ? current[key] : undefined
  return current
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function messageOf(text: string): unknown {
  const data = text
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => line.slice('data: '.length))
  return JSON.parse(data.length === 0 ? text : (data.at(-1) ?? '{}'))
}

export function mcpOver(
  fetcher: (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string },
  ) => Promise<{ status: number; text(): Promise<string> }>,
  url: string,
  token: string,
): Mcp {
  let id = 0
  const meta = {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientInfo': { name: 'eval-mcp', version: '0.0.0' },
    'io.modelcontextprotocol/clientCapabilities': {},
  }
  const send = async (method: string, params: Record<string, unknown>, name?: string) => {
    id += 1
    const response = await fetcher(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': method,
        ...(name === undefined ? {} : { 'mcp-name': name }),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta: meta } }),
    })
    return { status: response.status, message: messageOf(await response.text()) }
  }
  return {
    async list() {
      const tools: ListedTool[] = []
      const discovered = await send('server/discover', {})
      const said = field(discovered.message, 'result', 'instructions')
      const instructions = typeof said === 'string' ? said : ''
      let cursor: unknown
      do {
        const { status, message } = await send(
          'tools/list',
          typeof cursor === 'string' ? { cursor } : {},
        )
        const listed = field(message, 'result', 'tools')
        if (status !== 200 || !Array.isArray(listed)) {
          throw new Error(`tools/list answered ${status}: ${JSON.stringify(message).slice(0, 300)}`)
        }
        for (const tool of listed) {
          tools.push({
            name: String(field(tool, 'name')),
            description: textOf(field(tool, 'description')),
            inputSchema: isRecord(field(tool, 'inputSchema'))
              ? Object(field(tool, 'inputSchema'))
              : { type: 'object' },
          })
        }
        cursor = field(message, 'result', 'nextCursor')
      } while (typeof cursor === 'string')
      return { tools, instructions }
    },
    async call(name, input) {
      const { status, message } = await send('tools/call', { name, arguments: input }, name)
      const result = field(message, 'result')
      if (!isRecord(result)) {
        return { output: { status, error: field(message, 'error') ?? message }, isError: true }
      }
      const structured = result['structuredContent']
      const text = field(result, 'content', '0', 'text')
      return {
        output: structured ?? (Array.isArray(result['content']) ? text : undefined),
        isError: result['isError'] === true,
      }
    },
  }
}

async function claude(model: string, apiKey: string | undefined): Promise<Model> {
  const { default: Anthropic } = await import('@anthropic-ai/sdk')
  const client = new Anthropic(apiKey === undefined ? {} : { apiKey })
  return async (conversation) => {
    const messages: unknown[] = [{ role: 'user', content: conversation.prompt }]
    for (const step of conversation.steps) {
      messages.push(
        step.kind === 'calls'
          ? { role: 'assistant', content: step.raw }
          : {
              role: 'user',
              content: step.results.map((result) => ({
                type: 'tool_result',
                tool_use_id: result.id,
                content: JSON.stringify(result.output) ?? 'null',
                is_error: result.isError,
              })),
            },
      )
    }
    const response = await client.beta.messages.create({
      model,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: conversation.system,
      tools: conversation.tools.map((tool) => {
        const { $schema: _, ...schema } = tool.inputSchema
        return {
          name: tool.name,
          description: tool.description,
          input_schema: { type: 'object' as const, ...schema },
        }
      }),
      messages: JSON.parse(JSON.stringify(messages)),
    })
    if (response.stop_reason === 'refusal') throw new Error('the model refused the task')
    return {
      calls: response.content.flatMap((block) =>
        block.type === 'tool_use' && isRecord(block.input)
          ? [{ id: block.id, name: block.name, input: block.input }]
          : [],
      ),
      raw: response.content,
      billed: response.usage.input_tokens + response.usage.output_tokens,
    }
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      hollware: { type: 'string' },
      'token-file': { type: 'string' },
      'reader-token-file': { type: 'string' },
      'key-file': { type: 'string' },
      model: { type: 'string', default: 'claude-opus-5-5' },
    },
  })
  const hollware = values.hollware?.replace(/\/+$/, '')
  if (hollware === undefined || values['token-file'] === undefined) {
    throw new Error('Pass --hollware <url> and --token-file <file>')
  }
  const read = (file: string) => readFileSync(file, 'utf8').trim()
  const token = read(values['token-file'])
  const reader = read(values['reader-token-file'] ?? values['token-file'])
  const tasks: Task[] = JSON.parse(
    readFileSync(join(import.meta.dirname, '../tests/fixtures/eval-mcp/tasks.json'), 'utf8'),
  ).tasks
  const runs = await evaluate({
    tasks,
    mcpOf: (profile) => mcpOver(fetch, `${hollware}${PROFILES[profile]}`, token),
    reader: mcpOver(fetch, `${hollware}${PROFILES.full}`, reader),
    model: await claude(
      values.model,
      values['key-file'] === undefined ? undefined : read(values['key-file']),
    ),
    run: Date.now().toString(36),
  })
  for (const run of runs.filter((one) => !one.success)) {
    process.stdout.write(`  ${run.profile} ${run.task}: ${run.reasons.join('; ')}\n`)
  }
  const verdict = judge(summarize('full', runs), summarize('editorial', runs))
  process.stdout.write(`${verdict.lines.join('\n')}\n${verdict.ok ? 'OK' : 'FAILED'}\n`)
  if (!verdict.ok) process.exitCode = 1
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error: unknown) => {
    process.stderr.write(`eval-mcp: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
