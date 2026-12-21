import {
  isAgentGrant,
  isPersonalToken,
  isReadToken,
  isScope,
  SCOPES,
  type AdminPath,
} from '@hollware/core'
import {
  OAuthAuthorizationServer,
  OAuthResourceServer,
  type OAuthResourceAuth,
} from '@cloudflare/workers-oauth-provider'
import { effectiveScopes } from '../auth/roles.ts'
import { checkPersonalToken, type TokenRejection } from '../auth/token.ts'
import type { RequestPrincipal } from '../auth/types.ts'
import type { OAuthErrorLog } from '../http/types.ts'
import type { HollwareEnv } from '../index.ts'
import type { Clock } from '../ports.ts'
import { siteDb } from '../site/content.ts'
import { registeredClients } from './admin.ts'
import { openSince, sinceFor } from './grants.ts'

const ACCESS_TOKEN_TTL_SECONDS = 60 * 60
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60

export interface GrantProps {
  readonly userId: string
  readonly site: string
  readonly signedInAt: string
  readonly signIn?: string
}

export type ResourceName = 'mcp' | 'editorial' | 'v1'

const RESOURCE_NAMES = {
  mcp: 'Hollware MCP',
  editorial: 'Hollware MCP, editorial profile',
  v1: 'Hollware read API',
} as const satisfies Record<ResourceName, string>

export type Refusal = TokenRejection | 'no_user' | 'other_site'

export type Proceed = (principal: RequestPrincipal, auth: OAuthResourceAuth) => Promise<Response>

interface Pending {
  readonly proceed: Proceed
  readonly refused: (reason: Refusal) => void
  readonly defer: (promise: Promise<void>) => void
  readonly failed: (error: unknown) => void
}

export interface OAuthOptions {
  readonly sites: ReadonlySet<string>
  readonly clock: Clock
  readonly dynamicClientRegistration: boolean
  readonly decideWith: readonly string[] | null
  readonly adminPath: AdminPath
  readonly log: (entry: OAuthErrorLog) => void
}

export interface OAuth {
  readonly issuer: string
  readonly adminCallback: string
  readonly authorizationServer: OAuthAuthorizationServer<HollwareEnv>
  readonly resources: Readonly<Record<ResourceName, string>>
  readonly metadataUrls: Readonly<Record<ResourceName, string>>
  readonly protect: (
    resource: ResourceName,
    request: Request,
    env: HollwareEnv,
    ctx: ExecutionContext,
    pending: Pending,
  ) => Promise<Response>
}

function memberOf(db: D1Database, site: string, userId: string) {
  return db
    .prepare(
      `SELECT m.role, u.sign_ins_since AS since, u.admin_sign_ins_since AS adminSince
        FROM members AS m JOIN users AS u ON u.id = m.user_id
        WHERE m.site_id = ?1 AND m.user_id = ?2`,
    )
    .bind(site, userId)
    .first<{ role: string; since: string | null; adminSince: string | null }>()
}

function isGrantProps(value: unknown): value is Omit<GrantProps, 'signedInAt'> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'userId') === 'string' &&
    typeof Reflect.get(value, 'site') === 'string'
  )
}

export function createOAuth(options: OAuthOptions): (publicUrl: string) => OAuth {
  const built = new Map<string, OAuth>()
  return (publicUrl) => {
    const issuer = new URL(publicUrl).origin
    const existing = built.get(issuer)
    if (existing !== undefined) return existing
    const oauth = build(issuer, options)
    built.set(issuer, oauth)
    return oauth
  }
}

function build(issuer: string, options: OAuthOptions): OAuth {
  const resources = {
    mcp: `${issuer}/mcp`,
    editorial: `${issuer}/mcp/editorial`,
    v1: `${issuer}/v1`,
  } as const
  const metadataUrls = {
    mcp: `${issuer}/.well-known/oauth-protected-resource/mcp`,
    editorial: `${issuer}/.well-known/oauth-protected-resource/mcp/editorial`,
    v1: `${issuer}/.well-known/oauth-protected-resource/v1`,
  } as const
  const authorizationServer = new OAuthAuthorizationServer<HollwareEnv>({
    issuer,
    resources: [resources.mcp, resources.editorial, resources.v1],
    scopesSupported: [...SCOPES],
    accessTokenTTL: ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTTL: REFRESH_TOKEN_TTL_SECONDS,
    clientIdMetadataDocumentEnabled: true,
    ...(options.dynamicClientRegistration ? { clientRegistrationEndpoint: '/oauth/register' } : {}),
    onError: ({ code, internal }) => {
      options.log({ kind: 'oauth_error', code, reason: internal?.reason ?? null })
    },
  })

  const pending = new WeakMap<Request, Pending>()

  const validate =
    (env: HollwareEnv, request: Request) => async (resource: string, token: string) => {
      try {
        return await check(env, request, resource, token)
      } catch (error) {
        pending.get(request)?.failed(error)
        throw error
      }
    }

  const check = async (env: HollwareEnv, request: Request, resource: string, token: string) => {
    const refuse = (reason: Refusal) => {
      pending.get(request)?.refused(reason)
      return null
    }
    if (isPersonalToken(token) || isReadToken(token) || isAgentGrant(token)) {
      const check = await checkPersonalToken(env.DB, token, {
        sites: options.sites,
        now: options.clock.now(),
        contentOf: (site) => siteDb(env, site),
      })
      if (!check.ok) return refuse(check.reason)
      if (check.touch !== null) {
        const route = pending.get(request)
        if (route === undefined) await check.touch
        else route.defer(check.touch)
      }
      return { props: check.principal, audience: resource, scope: [...check.principal.scopes] }
    }
    const granted = await authorizationServer.validateToken<unknown>(resource, token, env)
    if (granted === null) return refuse('unknown')
    if (!isGrantProps(granted.props)) return refuse('unknown')
    const site = granted.props.site
    if (!options.sites.has(site)) return refuse('other_site')
    const member = await memberOf(env.DB, site, granted.props.userId)
    if (member === null) return refuse('no_user')
    const admin =
      typeof granted.props.signIn === 'string' ||
      (member.adminSince !== null &&
        (await registeredClients(env.DB, env.OAUTH_KV, granted.props.userId)).has(granted.clientId))
    if (!openSince(granted.props, sinceFor(admin, member))) return refuse('unknown')
    const principal: RequestPrincipal = {
      kind: 'oauth',
      userId: granted.props.userId,
      clientId: granted.clientId,
      site,
      scopes: effectiveScopes(member.role, granted.scope.filter(isScope)),
      ...(typeof granted.props.signIn === 'string'
        ? { person: { signIn: granted.props.signIn, decideWith: options.decideWith } }
        : {}),
    }
    return {
      props: principal,
      audience: granted.audience,
      expiresAt: granted.expiresAt,
      scope: [...principal.scopes],
      userId: principal.userId,
      clientId: principal.clientId,
    }
  }

  const resourceServer = (name: ResourceName) =>
    new OAuthResourceServer<HollwareEnv, RequestPrincipal>({
      resourceMetadata: {
        resource: resources[name],
        authorization_servers: [issuer],
        resource_name: RESOURCE_NAMES[name],
      },
      requiredScopes: ['content:read'],
      validateToken: validate,
      handler: {
        fetch: async (request, _env, ctx) => {
          const route = pending.get(request)
          if (route === undefined) {
            throw new Error('A protected route was reached without the gateway in front of it')
          }
          return await route.proceed(ctx.props, ctx.auth)
        },
      },
    })
  const servers = {
    mcp: resourceServer('mcp'),
    editorial: resourceServer('editorial'),
    v1: resourceServer('v1'),
  }

  return {
    issuer,
    adminCallback: `${issuer}${options.adminPath === '/' ? '' : '/admin'}/callback`,
    authorizationServer,
    resources,
    metadataUrls,
    protect: async (resource, request, env, ctx, route) => {
      pending.set(request, route)
      try {
        return await servers[resource].fetch(request, env, ctx)
      } finally {
        pending.delete(request)
      }
    },
  }
}
