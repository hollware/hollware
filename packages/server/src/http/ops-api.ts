import type { RequestPrincipal } from '../auth/types.ts'
import type { AuditLogFor } from '../mcp/index.ts'
import { HollwareError, OPERATIONS } from '@hollware/core'
import type { Context, Hono } from 'hono'
import { insufficientScope } from '../auth/index.ts'
import type { Handlers, OperationContext } from '../ops/types.ts'
import type { Proceed } from '../oauth/server.ts'
import { describeError } from '../mcp/errors.ts'
import type { ResolvedSite } from '@hollware/core'
import type { SharedContext } from './operation-context.ts'
import type { GatewayEnv, GatewayLogEntry } from './types.ts'
import { cross, Refusal } from '../boundary.ts'
import { operationLine } from '../audit/operations.ts'
import { ERROR_STATUSES } from './error-statuses.ts'
import { declaredRun, RUN_HEADERS } from '../ops/declared-run.ts'

export interface OpsApiOptions {
  readonly sites: ReadonlyMap<string, ResolvedSite>
  readonly handlers: Handlers
  readonly log: (entry: GatewayLogEntry) => void
  readonly protect: (c: Context<GatewayEnv>, proceed: Proceed) => Promise<Response>
  readonly metadataUrl: (c: Context<GatewayEnv>) => string
  readonly context: (
    c: Context<GatewayEnv>,
    site: ResolvedSite,
    requestId: string,
  ) => Promise<SharedContext>
  readonly audit?: (c: Context<GatewayEnv>, principal: RequestPrincipal) => Promise<AuditLogFor>
}

const CLIENT = { name: 'hollware-admin' }

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } })
}

export function installOpsApi(app: Hono<GatewayEnv>, options: OpsApiOptions): void {
  app.post('/v1/ops/:name', async (c) =>
    options.protect(c, async (principal) => {
      const requestId = c.get('requestId')
      const spec = OPERATIONS.find((operation) => operation.name === c.req.param('name'))
      if (spec === undefined) {
        return json(
          {
            code: 'invalid_input',
            message: `There is no operation ${c.req.param('name')}.`,
            fix: 'Use the name of an operation, as tools/list of MCP lists them.',
          },
          404,
        )
      }
      const site = options.sites.get(principal.site)
      if (site === undefined) throw new Error(`No site ${principal.site} for a checked token`)
      const audit = options.audit === undefined ? null : (await options.audit(c, principal))(CLIENT)
      const body: unknown = await c.req.json().catch(() => undefined)
      let context: OperationContext | undefined
      try {
        context = {
          ...(await options.context(c, site, requestId)),
          principal,
          view: 'head',
          client: CLIENT,
          requestId,
        }
        const output = await cross(
          {
            handlers: options.handlers,
            audit,
            declared: () => declaredRun('the headers', (field) => c.req.header(RUN_HEADERS[field])),
          },
          spec,
          body,
          context,
        )
        return json(output)
      } catch (error) {
        if (error instanceof Refusal) return insufficientScope(spec.scopes, options.metadataUrl(c))
        if (error instanceof HollwareError) {
          const line =
            context === undefined
              ? operationLine(spec, body, site.key, { errorCode: error.code })
              : null
          if (line !== null) await audit?.write(site, line)
          return json(
            { code: error.code, message: error.message, fix: error.fix },
            ERROR_STATUSES[error.code],
            error.code === 'unavailable' ? { 'retry-after': '60' } : {},
          )
        }
        options.log({
          kind: 'request_error',
          requestId,
          method: 'POST',
          path: c.req.path,
          detail: describeError(error),
        })
        return json(
          {
            code: 'internal',
            message: 'The operation failed on the server.',
            fix: `Try again. If it keeps failing, give the site operator this request id: ${requestId}.`,
          },
          500,
        )
      }
    }),
  )
}
