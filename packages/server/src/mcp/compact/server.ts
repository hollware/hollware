import { HollwareError, withImplied, type Scope } from '@hollware/core'
import {
  createMcpHandler,
  McpServer,
  type CallToolResult,
  type Implementation,
  type McpRequestContext,
  type ScopeChallengeHandler,
  type ServerContext,
  type StandardSchemaWithJSON,
  type Tool as ListedTool,
} from '@modelcontextprotocol/server'
import { authorize, cross, refusalLine, withinConfinement } from '../../boundary.ts'
import { OUTPUT_CAP_BYTES } from '../../limits.ts'
import { declaredRun, RUN_META } from '../../ops/declared-run.ts'
import type { Handlers, OperationContext } from '../../ops/types.ts'
import type { RunDeclaration } from '../../ports.ts'
import { OPEN_WORLD } from '../annotations.ts'
import { declaredClient } from '../envelope.ts'
import { describeError, internalError, timeoutError } from '../errors.ts'
import { errorResult } from '../result.ts'
import { memoizeJsonSchema } from '../tools.ts'
import type { McpCall, McpLogEntry } from '../types.ts'
import { EDITORIAL_INSTRUCTIONS } from './instructions.ts'
import { lean, operation } from './specs.ts'
import { compactTools, type CompactTool, type Runtime } from './tools.ts'

const PUBLIC_LIST = { ttlMs: 300_000, cacheScope: 'public' } as const
const PRIVATE_LIST = { ttlMs: 300_000, cacheScope: 'private' } as const

export interface EditorialOptions {
  readonly handlers: Handlers
  readonly serverInfo: Implementation
  readonly timeoutMs: number
  readonly openWorldTimeoutMs: number
  readonly maxBodyBytes: number
  readonly emit: (entry: McpLogEntry) => void
  readonly callOf: (request: McpRequestContext) => McpCall
}

const NO_RUN: RunDeclaration = { run: null, parent: null, onBehalfOf: null }

export function allowedTool(tool: CompactTool, scopes: readonly Scope[]): boolean {
  const granted = withImplied(scopes)
  return tool.alternatives.some(
    (needed) => authorize({ scopes: needed }, { scopes: granted }).allowed,
  )
}

const encoder = new TextEncoder()

function leanInput(schema: StandardSchemaWithJSON): StandardSchemaWithJSON {
  const standard = schema['~standard']
  return {
    '~standard': {
      version: standard.version,
      vendor: standard.vendor,
      types: standard.types,
      validate: (value, options) => standard.validate(value, options),
      jsonSchema: {
        input: (options) => lean(standard.jsonSchema.input(options)),
        output: (options) => standard.jsonSchema.output(options),
      },
    },
  }
}

const prepare = (tool: CompactTool) => ({
  tool,
  input: memoizeJsonSchema(leanInput(tool.input as never)),
  output: memoizeJsonSchema(tool.output as never),
})

type Prepared = ReturnType<typeof prepare>

let prepared: readonly Prepared[] | undefined

const preparedTools = (): readonly Prepared[] => (prepared ??= compactTools().map(prepare))

function listed({ tool, input, output }: Prepared): ListedTool {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: input['~standard'].jsonSchema.input({
      target: 'draft-2020-12',
    }) as ListedTool['inputSchema'],
    annotations: tool.annotations,
    outputSchema: output['~standard'].jsonSchema.output({
      target: 'draft-2020-12',
    }) as ListedTool['outputSchema'],
  }
}

export function editorialTools(): readonly ListedTool[] {
  return preparedTools().map(listed)
}

function challenge(tool: CompactTool, onDenied: () => void): ScopeChallengeHandler {
  return ({ authInfo }) => {
    if (allowedTool(tool, (authInfo?.scopes ?? []) as readonly Scope[])) return undefined
    onDenied()
    const [first = 'content:read', ...rest] = [...new Set(tool.alternatives.flat())]
    return {
      scopes: [first, ...rest],
      errorDescription: `${tool.name} requires every scope of one of its operations: ${tool.alternatives.map((needed) => needed.join(' ')).join(' | ')}`,
    }
  }
}

export function createEditorialHandler(options: EditorialOptions) {
  const { handlers, timeoutMs, emit } = options

  const runTool = async (
    tool: CompactTool,
    raw: unknown,
    mcp: ServerContext,
    call: McpCall,
  ): Promise<CallToolResult> => {
    const started = performance.now()
    const meta: unknown = mcp.mcpReq._meta
    let outcome: string | null = null
    let isError = false
    let failure: HollwareError | null = null
    let result: CallToolResult
    try {
      const declared = declaredRun('_meta', (field) =>
        typeof meta === 'object' && meta !== null ? Reflect.get(meta, RUN_META[field]) : undefined,
      )
      const base: OperationContext = {
        ...call.context,
        view: 'head',
        principal: call.principal,
        requestId: call.requestId,
        client: declaredClient(mcp.mcpReq.envelope),
      }
      const context = declared === undefined ? base : { ...base, run: declared }
      const audit = call.audit === undefined ? null : call.audit.log(context.client)
      const runtime: Runtime = {
        context,
        expired: () => performance.now() - started >= timeoutMs,
        cross: (name, input, given = {}) => {
          const spec = operation(name)
          const limit = OPEN_WORLD.has(name) ? options.openWorldTimeoutMs : timeoutMs
          return cross(
            {
              handlers,
              audit,
              declared: () =>
                given.parent === undefined
                  ? declared
                  : { ...(declared ?? NO_RUN), parent: given.parent },
              ...(given.bounded === true
                ? { deadline: { ms: limit, error: () => timeoutError(spec, limit) } }
                : {}),
            },
            spec,
            input,
            base,
          ) as Promise<Record<string, unknown>>
        },
      }
      const answer = await tool.run(raw, runtime)
      const output = tool.output.safeParse(answer.output)
      if (!output.success) {
        throw new TypeError(
          `${tool.name} answered something that is not its output: ${output.error.message}`,
        )
      }
      const text = JSON.stringify(output.data)
      const bytes = encoder.encode(text).length
      if (bytes > OUTPUT_CAP_BYTES) {
        throw new HollwareError(
          'output_too_large',
          `The answer of ${tool.name} is ${bytes} bytes, over the cap of ${OUTPUT_CAP_BYTES} bytes.`,
          'Ask for less: fewer reads or patches at once, a smaller limit, or one entry at a time.',
        )
      }
      outcome = String(Reflect.get(Object(output.data), 'outcome'))
      isError = answer.isError
      result = {
        content: [{ type: 'text', text }],
        structuredContent: output.data as Record<string, unknown>,
        isError,
      }
    } catch (error) {
      failure = error instanceof HollwareError ? error : internalError(call.requestId, error)
      isError = true
      result = errorResult(failure)
    }
    emit({
      kind: 'call',
      requestId: call.requestId,
      tool: tool.name,
      outcome,
      errorCode: failure?.code ?? null,
      isError,
      durationMs: Math.round(performance.now() - started),
      detail: failure === null || failure.cause === undefined ? null : describeError(failure.cause),
    })
    return result
  }

  const refused = (tool: CompactTool, call: McpCall) => () => {
    emit({
      kind: 'call',
      requestId: call.requestId,
      tool: tool.name,
      outcome: null,
      errorCode: 'insufficient_scope',
      isError: true,
      durationMs: 0,
      detail: null,
    })
    for (const name of new Set(tool.operations)) {
      const spec = operation(name)
      if (authorize(spec, call.principal).allowed) continue
      const line = refusalLine(spec, call.context.site.key)
      if (line !== null && call.audit !== undefined) {
        call.audit.defer(call.audit.log(null).write(call.context.site, line))
      }
    }
  }

  const buildServer = (request: McpRequestContext): McpServer => {
    const call = options.callOf(request)
    const personal = call.principal.kind === 'token'
    const server = new McpServer(options.serverInfo, {
      capabilities: { tools: { listChanged: false } },
      instructions: EDITORIAL_INSTRUCTIONS,
      cacheHints: { 'tools/list': personal ? PRIVATE_LIST : PUBLIC_LIST },
    })
    for (const entry of preparedTools()) {
      const { tool } = entry
      server.registerTool(
        tool.name,
        {
          title: tool.title,
          description: tool.description,
          inputSchema: entry.input,
          outputSchema: entry.output,
          annotations: tool.annotations,
          scopeChallenge: challenge(tool, refused(tool, call)),
        },
        (input, mcp) => runTool(tool, input, mcp, call),
      )
    }
    if (personal) {
      const tools = preparedTools()
        .filter(
          ({ tool }) =>
            allowedTool(tool, call.principal.scopes) &&
            tool.operations.every((name) => withinConfinement(call.principal, name, undefined)),
        )
        .map(listed)
      server.server.setRequestHandler('tools/list', () => ({ tools }))
    }
    return server
  }

  return createMcpHandler(buildServer, {
    maxRequestBodySize: options.maxBodyBytes,
    onerror: (error) => emit({ kind: 'protocol_error', message: error.message }),
  })
}
