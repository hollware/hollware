import { refused } from '../http/json.ts'
import {
  HollwareError,
  isAgentGrant,
  isPersonalToken,
  OPERATIONS,
  type ResolvedSite,
} from '@hollware/core'
import { actorOf, createAuditLog, type AuditLogEntry } from '../audit/log.ts'
import { readBearerToken, unauthorized } from '../auth/index.ts'
import { ROLE_REFUSAL } from '../auth/responses.ts'
import { checkPersonalToken } from '../auth/token.ts'
import type { TokenPrincipal, TokenRejection } from '../auth/token-check.ts'
import { operationContext, type OperationContextDeps } from '../http/operation-context.ts'
import type { AuthRefusedLog, EnqueueFailedLog } from '../http/types.ts'
import type { HollwareEnv } from '../index.ts'
import { describeError } from '../mcp/errors.ts'
import type { AuditLogFor, McpEndpoint } from '../mcp/types.ts'
import { cross } from '../boundary.ts'
import { declaredRun } from '../ops/declared-run.ts'
import type { Handlers, OperationContext } from '../ops/types.ts'
import { forCaller, type RpcLogEntry } from './methods.ts'
import { siteDb } from '../site/content.ts'

export type OpsLogEntry = RpcLogEntry | AuthRefusedLog | EnqueueFailedLog | AuditLogEntry

export interface OpsDeps extends OperationContextDeps {
  readonly sites: ReadonlyMap<string, ResolvedSite>
  readonly siteKeys: ReadonlySet<string>
  readonly handlers: Handlers
  readonly mcp: McpEndpoint
  readonly log: (entry: OpsLogEntry) => void
}

const CLIENT = { name: 'binding' }

function tokenRefused(reason: TokenRejection): HollwareError {
  return reason === 'insufficient_role'
    ? new HollwareError('insufficient_scope', ROLE_REFUSAL.message, ROLE_REFUSAL.fix)
    : new HollwareError(
        'unauthorized',
        'The token was not accepted.',
        'Pass a personal token (hw_pat_) of a member of the site as { token }: create one with `hollware token create`. A read token reads over the read API only.',
      )
}

function tokenOf(options: unknown): unknown {
  return typeof options === 'object' && options !== null ? Reflect.get(options, 'token') : undefined
}

export interface OpsCalls {
  readonly runOperation: (
    env: HollwareEnv,
    ctx: ExecutionContext,
    name: unknown,
    input: unknown,
    options: unknown,
  ) => Promise<unknown>
  readonly serveMcp: (
    env: HollwareEnv,
    ctx: ExecutionContext,
    request: Request,
  ) => Promise<Response>
}

export function opsCalls(deps: OpsDeps): OpsCalls {
  const principalOf = async (
    env: HollwareEnv,
    ctx: ExecutionContext,
    requestId: string,
    token: unknown,
  ): Promise<TokenPrincipal | TokenRejection> => {
    if (typeof token !== 'string' || !(isPersonalToken(token) || isAgentGrant(token))) {
      deps.log({ kind: 'auth_refused', requestId, reason: token === null ? 'no_token' : 'unknown' })
      return 'unknown'
    }
    await deps.refresh?.(env.DB)
    const check = await checkPersonalToken(env.DB, token, {
      sites: deps.siteKeys,
      now: deps.clock.now(),
      contentOf: (site) => siteDb(env, site),
    })
    if (!check.ok) {
      deps.log({ kind: 'auth_refused', requestId, reason: check.reason })
      return check.reason
    }
    if (check.touch !== null) ctx.waitUntil(check.touch)
    return check.principal
  }

  const auditOf =
    (env: HollwareEnv, principal: TokenPrincipal, requestId: string): AuditLogFor =>
    (meta) =>
      createAuditLog({
        db: env.DB,
        actor: actorOf(principal, meta, null),
        requestId,
        address: null,
        master: env.HOLLWARE_SECRET,
        now: () => deps.clock.now(),
        log: deps.log,
      })

  const siteOf = (principal: TokenPrincipal): ResolvedSite => {
    const site = deps.sites.get(principal.site)
    if (site === undefined) throw new Error(`No site ${principal.site} for a checked token`)
    return site
  }

  const runOperation = async (
    env: HollwareEnv,
    ctx: ExecutionContext,
    name: unknown,
    input: unknown,
    options: unknown,
  ): Promise<unknown> => {
    const requestId = crypto.randomUUID()
    const method = `ops:${String(name)}`
    let principal: TokenPrincipal | TokenRejection
    try {
      principal = await principalOf(env, ctx, requestId, tokenOf(options))
    } catch (error) {
      throw forCaller(deps, requestId, method, error)
    }
    if (typeof principal === 'string') throw tokenRefused(principal)
    const spec = OPERATIONS.find((operation) => operation.name === name)
    if (spec === undefined) {
      throw new HollwareError(
        'invalid_input',
        `There is no operation ${String(name)}.`,
        'Use the name of an operation, as tools/list of MCP lists them.',
      )
    }
    const site = siteOf(principal)
    const audit = auditOf(env, principal, requestId)(CLIENT)
    try {
      const context: OperationContext = {
        ...(await operationContext(deps, env, ctx, site, requestId)),
        principal,
        view: 'head',
        client: CLIENT,
        requestId,
      }
      return await cross(
        {
          handlers: deps.handlers,
          audit,
          declared: () =>
            declaredRun('the options', (field) =>
              typeof options === 'object' && options !== null
                ? Reflect.get(options, field)
                : undefined,
            ),
        },
        spec,
        input,
        context,
      )
    } catch (error) {
      throw forCaller(deps, requestId, method, error)
    }
  }

  const serveMcp = async (
    env: HollwareEnv,
    ctx: ExecutionContext,
    request: Request,
  ): Promise<Response> => {
    const requestId = crypto.randomUUID()
    const token = readBearerToken(request)
    try {
      const principal = await principalOf(env, ctx, requestId, token)
      if (typeof principal === 'string') return unauthorized(token === null ? undefined : principal)
      return await deps.mcp.fetch(request, {
        principal,
        requestId,
        ...(new URL(request.url).pathname === '/mcp/editorial'
          ? { profile: 'editorial' as const }
          : {}),
        context: await operationContext(deps, env, ctx, siteOf(principal), requestId),
        audit: {
          log: auditOf(env, principal, requestId),
          defer: (work) => {
            ctx.waitUntil(work)
          },
        },
      })
    } catch (error) {
      if (error instanceof HollwareError && error.code === 'unavailable')
        return refused(error.code, error.message, error.fix, 503)
      deps.log({
        kind: 'rpc_error',
        requestId,
        method: 'fetch',
        errorCode: null,
        detail: describeError(error),
      })
      return refused(
        'internal',
        'The request failed on the server.',
        `Try again. If it keeps failing, give the site operator this request id: ${requestId}.`,
        500,
      )
    }
  }

  return { runOperation, serveMcp }
}
