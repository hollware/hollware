import { readFileSync } from 'node:fs'

import { isRecord, isUnanswered, type ListedTool } from './mcp.ts'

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

export type Step =
  | { readonly kind: 'calls'; readonly calls: readonly ToolCall[]; readonly raw?: unknown }
  | { readonly kind: 'results'; readonly results: readonly ToolResult[] }

export interface Conversation {
  readonly system: string
  readonly prompt: string
  readonly tools: readonly ListedTool[]
  readonly steps: readonly Step[]
}

export interface Tokens {
  readonly input: number
  readonly output: number
  readonly cacheCreation: number
  readonly cacheRead: number
}

export const NO_TOKENS: Tokens = { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 }

export function added(one: Tokens, other: Tokens): Tokens {
  return {
    input: one.input + other.input,
    output: one.output + other.output,
    cacheCreation: one.cacheCreation + other.cacheCreation,
    cacheRead: one.cacheRead + other.cacheRead,
  }
}

export interface Accounted {
  readonly served?: string
  readonly usage?: Tokens
  readonly attempts?: number
  readonly elapsedMs?: number
}

export interface Reply extends Accounted {
  readonly calls: readonly ToolCall[]
  readonly raw?: unknown
}

export type Model = (conversation: Conversation) => Promise<Reply>

export const MODEL_PARAMS = { max_tokens: 16000, fallbacks: 'none' } as const

export const CATEGORIES = [
  'rate_limited',
  'overloaded',
  'server_error',
  'transport',
  'authentication',
  'invalid_request',
  'model_mismatch',
  'mcp_unanswered',
  'refused',
  'unverifiable',
  'usage',
  'unknown',
] as const

export type Category = (typeof CATEGORIES)[number]

const INFRASTRUCTURE: ReadonlySet<Category> = new Set([
  'rate_limited',
  'overloaded',
  'server_error',
  'transport',
])

export interface Failure {
  readonly category: Category
  readonly status: number | null
}

export class Refusal extends Error {
  readonly accounted: Accounted

  constructor(accounted: Accounted = {}) {
    super('refused')
    this.accounted = accounted
  }
}

export class Failed extends Error {
  readonly failure: Failure
  readonly accounted: Accounted

  constructor(failure: Failure, accounted: Accounted = {}) {
    super(describe(failure))
    this.failure = failure
    this.accounted = accounted
  }
}

export function describe(failure: Failure): string {
  return failure.status === null ? failure.category : `${failure.category} (${failure.status})`
}

export function isInfrastructure(failure: Failure): boolean {
  return INFRASTRUCTURE.has(failure.category)
}

function statusOf(error: unknown): number | null {
  const status = isRecord(error) || error instanceof Error ? Reflect.get(error, 'status') : null
  return typeof status === 'number' && Number.isInteger(status) ? status : null
}

export function failureOf(error: unknown): Failure {
  if (error instanceof Failed) return error.failure
  if (error instanceof Refusal) return { category: 'refused', status: null }
  if (error instanceof Usage) return { category: 'usage', status: null }
  if (isUnanswered(error)) return { category: 'mcp_unanswered', status: error.status }
  const status = statusOf(error)
  if (status === 429) return { category: 'rate_limited', status }
  if (status === 529) return { category: 'overloaded', status }
  if (status === 408) return { category: 'transport', status }
  if (status !== null && status >= 500) return { category: 'server_error', status }
  if (status === 401 || status === 403) return { category: 'authentication', status }
  if (status !== null && status >= 400) return { category: 'invalid_request', status }
  const name = error instanceof Error ? error.name : ''
  if (/^API(Connection|ConnectionTimeout|UserAbort)Error$/.test(name)) {
    return { category: 'transport', status: null }
  }
  return { category: 'unknown', status }
}

const isBug = (error: unknown) =>
  error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError

export const RETRY = { attempts: 5, baseMs: 2_000, factor: 2 } as const

export type Sleep = (ms: number) => Promise<void>

export const sleeping: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function retried<T>(
  work: (attempt: number) => Promise<T>,
  sleep: Sleep,
  policy: { readonly attempts: number; readonly baseMs: number; readonly factor: number } = RETRY,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work(attempt)
    } catch (error) {
      if (isBug(error)) throw error
      const failure = failureOf(error)
      if (!isInfrastructure(failure) || attempt >= policy.attempts) {
        throw new Failed(failure, { attempts: attempt })
      }
      await sleep(policy.baseMs * policy.factor ** (attempt - 1))
    }
  }
}

export type Clock = () => number

export const CLIENT = { maxRetries: 0 } as const

export function clientOptions(apiKey: string | undefined) {
  return apiKey === undefined ? { ...CLIENT } : { ...CLIENT, apiKey }
}

export function tokensOf(usage: {
  readonly input_tokens: number
  readonly output_tokens: number
  readonly cache_creation_input_tokens?: number | null
  readonly cache_read_input_tokens?: number | null
}): Tokens {
  return {
    input: usage.input_tokens,
    output: usage.output_tokens,
    cacheCreation: usage.cache_creation_input_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
  }
}

export function sameModel(requested: string, served: string): boolean {
  return served === requested || new RegExp(`^${requested}-\\d{8}$`).test(served)
}

export const toolsOf = (tools: readonly ListedTool[]) =>
  tools.map((tool) => {
    const { $schema: _, ...schema } = tool.inputSchema
    return {
      name: tool.name,
      description: tool.description,
      input_schema: { type: 'object' as const, ...schema },
    }
  })

export interface Messaging {
  readonly messages: {
    create(
      params: import('@anthropic-ai/sdk').default.Messages.MessageCreateParamsNonStreaming,
    ): Promise<{
      readonly model: string
      readonly stop_reason: string | null
      readonly content: readonly {
        readonly type: string
        readonly id?: string
        readonly name?: string
        readonly input?: unknown
      }[]
      readonly usage: {
        readonly input_tokens: number
        readonly output_tokens: number
        readonly cache_creation_input_tokens?: number | null
        readonly cache_read_input_tokens?: number | null
      }
    }>
  }
}

export function claude(
  client: Messaging,
  model: string,
  sleep: Sleep = sleeping,
  clock: Clock = () => performance.now(),
): Model {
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
    const started = clock()
    let attempts = 0
    let response
    try {
      response = await retried((attempt) => {
        attempts = attempt
        return client.messages.create({
          model,
          max_tokens: MODEL_PARAMS.max_tokens,
          system: conversation.system,
          tools: toolsOf(conversation.tools),
          messages: JSON.parse(JSON.stringify(messages)),
        })
      }, sleep)
    } catch (error) {
      if (!(error instanceof Failed)) throw error
      throw new Failed(error.failure, { attempts, elapsedMs: clock() - started })
    }
    const accounted = {
      served: response.model,
      usage: tokensOf(response.usage),
      attempts,
      elapsedMs: clock() - started,
    }
    if (response.stop_reason === 'refusal' && sameModel(model, response.model)) {
      throw new Refusal(accounted)
    }
    return {
      calls: response.content.flatMap((block) =>
        block.type === 'tool_use' && isRecord(block.input)
          ? [{ id: String(block.id), name: String(block.name), input: block.input }]
          : [],
      ),
      raw: response.content,
      ...accounted,
    }
  }
}

export class Usage extends Error {}

const API_KEY = /^sk-ant-[A-Za-z0-9_-]+$/

export function apiKeyOf(text: string): string {
  const lines = text.replace(/\r?\n$/, '').split(/\r?\n/)
  const [line] = lines
  if (lines.length !== 1 || line === undefined || !API_KEY.test(line)) {
    throw new Usage('The file does not hold an Anthropic API key alone on one line')
  }
  return line
}

export const readKey = (file: string): string => apiKeyOf(readFileSync(file, 'utf8'))

export function safely(error: unknown): string {
  return error instanceof Usage ? error.message : describe(failureOf(error))
}

export const SHOWN_ONCE: ReadonlySet<string> = new Set(['secret', 'urls'])

export const REDACTED = '[redacted]'

const CREDENTIAL_PARAM = /token|sig|signature|secret|key|credential|auth|hollware-preview|^x-amz-/i

const CREDENTIALS = [/\bhw_[a-z]+_[A-Za-z0-9_-]+/g, /sk-ant-[A-Za-z0-9_-]+/g]

function redactedText(text: string): string {
  const bare = CREDENTIALS.reduce((said, pattern) => said.replace(pattern, REDACTED), text)
  return bare.replace(/\bhttps?:\/\/[^\s"'<>]+/g, (found) => {
    let url: URL
    try {
      url = new URL(found)
    } catch {
      return found
    }
    const named = [...url.searchParams.keys()].filter((name) => CREDENTIAL_PARAM.test(name))
    if (named.length === 0 && url.username === '' && url.password === '') return found
    url.username = ''
    url.password = ''
    for (const name of named) url.searchParams.set(name, REDACTED)
    return url.toString()
  })
}

export function redacted(value: unknown): unknown {
  if (typeof value === 'string') return redactedText(value)
  if (Array.isArray(value)) return value.map(redacted)
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, one]) => [
        name,
        SHOWN_ONCE.has(name) && one !== undefined && one !== null ? REDACTED : redacted(one),
      ]),
    )
  }
  return value
}
