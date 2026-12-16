import type { Operation } from '@hollware/core'
import {
  CLIENT_CAPABILITIES_META_KEY,
  MissingRequiredClientCapabilityError,
  ProtocolError,
  ProtocolErrorCode,
  type CallToolResult,
  type InputRequiredResult,
  type McpServer,
  type ServerContext,
} from '@modelcontextprotocol/server'
import { looseObject } from 'zod'
import { OPERATION_RETENTION_DAYS } from '../db/operations.ts'
import { mayFollow } from '../ops/follow.ts'
import type { CopyProgress, StoredOperation } from '../ports.ts'
import type { McpCall } from './types.ts'

export const TASKS_EXTENSION = 'io.modelcontextprotocol/tasks'

const TASK_TOOLS: readonly string[] = ['create_content_version']

export const TASK_TTL_MS = OPERATION_RETENTION_DAYS * 86_400_000

export const TASK_POLL_MS = 2_000

type Run = (
  spec: Operation,
  input: unknown,
  mcp: ServerContext,
) => Promise<CallToolResult | InputRequiredResult>

type Complete = (spec: Operation, output: Readonly<Record<string, unknown>>) => CallToolResult

interface Served {
  readonly specs: readonly Operation[]
  readonly run: Run
  readonly complete: Complete
}

type Handler = (request: unknown, mcp: ServerContext) => Promise<CallToolResult>

interface Handled {
  _getRequestHandler(method: string): Handler | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function declaresTasks(envelope: unknown): boolean {
  const capabilities = isRecord(envelope) ? envelope[CLIENT_CAPABILITIES_META_KEY] : undefined
  const extensions = isRecord(capabilities) ? capabilities['extensions'] : undefined
  return isRecord(extensions) && isRecord(extensions[TASKS_EXTENSION])
}

function declared(mcp: ServerContext): void {
  if (declaresTasks(mcp.mcpReq.envelope)) return
  throw new MissingRequiredClientCapabilityError({
    requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } },
  })
}

function unknownTask(): ProtocolError {
  return new ProtocolError(
    ProtocolErrorCode.InvalidParams,
    'No task you may follow has this taskId: it is the id of a receipt, as tools/call answered it.',
  )
}

const TASK_PARAMS = { params: looseObject({}) }

function statusMessage(progress: CopyProgress): string {
  const counted =
    progress.total === null ? `${progress.done}` : `${progress.done} of ${progress.total}`
  const step = `${progress.phase}: ${counted}`
  if (progress.cancelRequestedAt !== null) return `Cancelling at its next step (${step}).`
  if (progress.retries > 0) return `Retrying after ${progress.retries} failed steps (${step}).`
  return step
}

function taskOf(
  found: StoredOperation,
  spec: Operation,
  progress: CopyProgress,
  complete: Complete,
): Record<string, unknown> {
  const base = {
    resultType: 'complete',
    taskId: found.id,
    createdAt: found.createdAt,
    lastUpdatedAt: found.updatedAt,
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: TASK_POLL_MS,
  }
  if (progress.job === 'cancelled') return { ...base, status: 'cancelled' }
  if (found.state === 'running') {
    return { ...base, status: 'working', statusMessage: statusMessage(progress) }
  }
  const answer: Readonly<Record<string, unknown>> = found.result ?? {}
  if (found.state === 'failed') {
    return {
      ...base,
      status: 'failed',
      error: {
        code: ProtocolErrorCode.InternalError,
        message: typeof answer['message'] === 'string' ? answer['message'] : 'The task failed.',
        data: { code: answer['code'], fix: answer['fix'] },
      },
    }
  }
  return { ...base, status: 'completed', result: complete(spec, answer) }
}

export function serveTasks(
  server: McpServer,
  call: McpCall,
  { specs, run, complete }: Served,
): void {
  const named = new Map<string, Operation>(specs.map((spec) => [spec.name, spec]))
  const taskTool = (name: string) => (TASK_TOOLS.includes(name) ? named.get(name) : undefined)
  const store = call.context.store
  const site = call.context.site.key
  const original = (server.server as unknown as Handled)._getRequestHandler('tools/call')
  if (original === undefined) throw new Error('The MCP server has no tools/call to serve tasks on')

  const followed = async (params: Record<string, unknown>) => {
    const id = params['taskId']
    if (typeof id !== 'string') throw unknownTask()
    const found = await store.findOperation(site, { id })
    const spec = found === null ? undefined : taskTool(found.name)
    if (found === null || spec === undefined || !mayFollow(found, spec, call.principal)) {
      throw unknownTask()
    }
    const progress = await store.copyProgress(site, found.id)
    if (progress === null) throw unknownTask()
    return { found, spec, progress }
  }

  server.server.setRequestHandler('tools/call', async (request, mcp) => {
    const spec = taskTool(request.params.name)
    if (spec === undefined || !declaresTasks(mcp.mcpReq.envelope)) return original(request, mcp)
    const input = request.params.arguments ?? {}
    const parsed = spec.input.safeParse(input)
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `Input validation error: Invalid arguments for tool ${spec.name}: ${issues.join('; ')}`,
      )
    }
    const result = await run(spec, input, mcp)
    const output = 'structuredContent' in result ? result.structuredContent : undefined
    const receipt = isRecord(output) ? output['receipt'] : undefined
    const id = isRecord(receipt) ? receipt['id'] : undefined
    if (!isRecord(output) || output['outcome'] !== 'preparing' || typeof id !== 'string') {
      return result
    }
    const { found } = await followed({ taskId: id })
    return {
      content: [],
      resultType: 'task',
      taskId: found.id,
      status: 'working',
      createdAt: found.createdAt,
      lastUpdatedAt: found.updatedAt,
      ttlMs: TASK_TTL_MS,
      pollIntervalMs: TASK_POLL_MS,
    }
  })

  server.server.setRequestHandler('tasks/get', TASK_PARAMS, async (params, mcp) => {
    declared(mcp)
    const { found, spec, progress } = await followed(params)
    return taskOf(found, spec, progress, complete)
  })

  server.server.setRequestHandler('tasks/cancel', TASK_PARAMS, async (params, mcp) => {
    declared(mcp)
    const { found } = await followed(params)
    const cancel = named.get('cancel_operation')
    if (cancel === undefined) throw new Error('There is no cancel_operation to cancel a task with')
    const answered = await run(cancel, { id: found.id }, mcp)
    if ('isError' in answered && answered.isError === true) throw unknownTask()
    return { resultType: 'complete' }
  })

  server.server.setRequestHandler('tasks/update', TASK_PARAMS, async (_params, mcp) => {
    declared(mcp)
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      'No task of Hollware asks for input: tasks/update has nothing to answer.',
    )
  })
}
