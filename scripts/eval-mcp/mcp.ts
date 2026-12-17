export interface ListedTool {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
}

export interface Answer {
  readonly output: unknown
  readonly isError: boolean
}

export interface Mcp {
  list(): Promise<{ tools: ListedTool[]; instructions: string }>
  call(name: string, input: Record<string, unknown>): Promise<Answer>
}

export type Fetcher = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ status: number; text(): Promise<string> }>

export class Unanswered extends Error {
  override readonly name = 'Unanswered'
  readonly status: number | null
  readonly unresolved: boolean

  constructor(
    method: string,
    status: number | null,
    { code, unresolved = false }: { code?: string; unresolved?: boolean } = {},
  ) {
    const said = status === null ? `${method} got no answer` : `${method} answered ${status}`
    super(code === undefined ? said : `${said} ${code}`)
    this.status = status
    this.unresolved = unresolved
  }
}

const INTERRUPTIONS = ['timeout', 'internal'] as const

function interruptionOf(output: unknown): (typeof INTERRUPTIONS)[number] | undefined {
  const results = field(output, 'results')
  const codes = [
    field(output, 'code'),
    ...(Array.isArray(results) ? results.map((one) => field(one, 'error', 'code')) : []),
  ]
  return INTERRUPTIONS.find((code) => codes.includes(code))
}

export const isUnanswered = (error: unknown): error is Unanswered =>
  error instanceof Error && error.name === 'Unanswered'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function field(value: unknown, ...path: string[]): unknown {
  let current = value
  for (const key of path) current = isRecord(current) ? current[key] : undefined
  return current
}

export function outputOf(result: Record<string, unknown>): unknown {
  if (result['structuredContent'] !== undefined) return result['structuredContent']
  const content = result['content']
  if (!Array.isArray(content)) return undefined
  const texts = content.flatMap((block) =>
    isRecord(block) && block['type'] === 'text' && typeof block['text'] === 'string'
      ? [block['text']]
      : [],
  )
  if (texts.length === 0) return undefined
  const text = texts.join('\n')
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function messageOf(text: string): unknown {
  const data = text
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => line.slice('data: '.length))
  try {
    return JSON.parse(data.length === 0 ? text : (data.at(-1) ?? ''))
  } catch {
    return undefined
  }
}

export function mcpOver(fetcher: Fetcher, url: string, token: string): Mcp {
  let id = 0
  const reads = new Set<string>()
  const meta = {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientInfo': { name: 'eval-mcp', version: '0.0.0' },
    'io.modelcontextprotocol/clientCapabilities': {},
  }
  const send = async (method: string, params: Record<string, unknown>, name?: string) => {
    id += 1
    let status: number
    let text: string
    try {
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
      status = response.status
      text = await response.text()
    } catch {
      throw new Unanswered(method, null)
    }
    const message = messageOf(text)
    if (!isRecord(message)) throw new Unanswered(method, status)
    return { status, message }
  }
  return {
    async list() {
      const tools: ListedTool[] = []
      const discovered = await send('server/discover', {})
      if (discovered.status !== 200 || !isRecord(discovered.message['result'])) {
        throw new Unanswered('server/discover', discovered.status)
      }
      const said = field(discovered.message, 'result', 'instructions')
      const instructions = typeof said === 'string' ? said : ''
      let cursor: unknown
      do {
        const { status, message } = await send(
          'tools/list',
          typeof cursor === 'string' ? { cursor } : {},
        )
        const listed = field(message, 'result', 'tools')
        if (status !== 200 || !Array.isArray(listed)) throw new Unanswered('tools/list', status)
        for (const tool of listed) {
          const schema = field(tool, 'inputSchema')
          const description = field(tool, 'description')
          if (field(tool, 'annotations', 'readOnlyHint') === true) {
            reads.add(String(field(tool, 'name')))
          }
          tools.push({
            name: String(field(tool, 'name')),
            description: typeof description === 'string' ? description : '',
            inputSchema: isRecord(schema) ? schema : { type: 'object' },
          })
        }
        cursor = field(message, 'result', 'nextCursor')
      } while (typeof cursor === 'string')
      return { tools, instructions }
    },
    async call(name, input) {
      const writes = !reads.has(name)
      const { status, message } = await send('tools/call', { name, arguments: input }, name).catch(
        (error: unknown) => {
          throw isUnanswered(error)
            ? new Unanswered('tools/call', error.status, { unresolved: writes })
            : error
        },
      )
      const result = message['result']
      if (!isRecord(result)) {
        if (status >= 500) throw new Unanswered('tools/call', status, { unresolved: writes })
        return { output: { status, error: message['error'] ?? null }, isError: true }
      }
      const output = outputOf(result)
      const code = interruptionOf(output)
      if (code !== undefined) {
        throw new Unanswered('tools/call', status, {
          code,
          unresolved: writes && code === 'timeout',
        })
      }
      return { output, isError: result['isError'] === true }
    },
  }
}
