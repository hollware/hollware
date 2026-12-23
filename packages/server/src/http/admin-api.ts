import { json } from './json.ts'
import {
  AGENT_SCOPE_CEILING,
  canSignPreviews,
  generatePersonalToken,
  generateReadToken,
  HollwareError,
  hashPersonalToken,
  isId,
  isScope,
  newId,
  parseHollwareEvent,
  boundedGrant,
  parseTokenBounds,
  PERSONAL_TOKEN_TTL_DAYS,
  PREVIEW_EMBED_PARAM,
  PREVIEW_QUERY_PARAM,
  emailAddress,
  type ResolvedAuth,
  type ResolvedSite,
  type Scope,
} from '@hollware/core'
import { and, desc, eq, isNull } from 'drizzle-orm'
import type { Context, Hono } from 'hono'
import { insufficientScope } from '../auth/index.ts'
import { parseTokenScopes } from '../auth/token-check.ts'
import { effectiveScopes, isRole, mayAssign, ROLES, type Role } from '../auth/roles.ts'
import { languageOf, sendInvitation } from '../identity/invitation-mail.ts'
import { anonymizePerson, formerPeople } from '../identity/anonymize.ts'
import { removeMember, setRole, type PeopleChange } from '../identity/people.ts'
import type { Principal, RequestPrincipal } from '../auth/types.ts'
import type { AuditAction } from '@hollware/core'
import type { AuditLine } from '../audit/log.ts'
import type { AuditLogFor } from '../mcp/index.ts'
import { connect } from '../db/d1.ts'
import { failedDeliveries, sendAgain, type FailedDelivery } from '../db/events.ts'
import { purgeEntry } from '../db/purge.ts'
import { refusalOf } from '../db/refusals.ts'
import { previewGrantsOf } from '../preview/grants.ts'
import { pageUrlOf } from '../ops/preview-entry.ts'
import { enqueue } from '../events/run.ts'
import { creationOf } from '../structure/compiling.ts'
import { matchingSite } from '../structure/store.ts'
import { contentStore, siteDb } from '../site/content.ts'
import { editorById, leavePresence, touchPresence } from '../db/presence.ts'
import { collectionOfEntry } from '../ops/collections.ts'
import { processFor } from '../ops/markdown-for.ts'
import { entryAnswer } from '../ops/get-entry.ts'
import { mediaOfEnv } from '../media/cloudflare.ts'
import { invitations, members, tokens, users } from '../db/schema.ts'
import {
  cleanName,
  createInvitation,
  signOutEverywhere,
  markSent,
  identitiesOf,
  MAX_NAME_LENGTH,
  membershipsOf,
  passkeySummaries,
  removePasskey,
  renamePasskey,
  renewInvitation,
  revokeInvitation,
  renameUser,
  signInsOf,
} from '../identity/store.ts'
import {
  adminClient,
  adminClientIds,
  adminOrigins,
  isAdminClient,
  isPending,
} from '../oauth/admin.ts'
import { closes, everyGrant, grantsOf, markedAdmin, siteOf, type SignIns } from '../oauth/grants.ts'
import {
  ACTIVITY_CSV_COLUMNS,
  ActivityInputError,
  activityCsvRow,
  readActivity,
  type ActivityFilters,
} from '../audit/read.ts'
import type { OAuth, Proceed } from '../oauth/server.ts'
import type { Clock } from '../ports.ts'
import type { GatewayEnv, GatewayLogEntry } from './types.ts'
import * as agentsApi from './agents-api.ts'
import * as delegations from './grants-api.ts'
import { isNewer, latestRelease } from './release.ts'
import manifest from '../../package.json' with { type: 'json' }
import type { GrantSummary, OAuthHelpers } from '@cloudflare/workers-oauth-provider'

const INVITATION_DAYS = 7
const INVITABLE = ['admin', 'editor', 'author', 'reviewer'] as const
const ACTIVITY_PAGE = 50
const DELIVERIES_PAGE = 50
const ACTIVITY_CSV_MAX = 10_000

export interface AdminApiOptions {
  readonly auth?: ResolvedAuth
  readonly sites: ReadonlySet<string>
  readonly site: (key: string) => ResolvedSite | undefined
  readonly audit: (c: Context<GatewayEnv>, principal: RequestPrincipal) => Promise<AuditLogFor>
  readonly clock: Clock
  readonly oauth: (publicUrl: string) => OAuth
  readonly protect: (c: Context<GatewayEnv>, proceed: Proceed) => Promise<Response>
  readonly metadataUrl: (c: Context<GatewayEnv>) => string
  readonly log?: (entry: GatewayLogEntry) => void
}

const REFUSAL_CODES = {
  400: 'invalid_input',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
} as const

async function refusalCode(answer: Response): Promise<string> {
  const body: unknown = await answer
    .clone()
    .json()
    .catch(() => null)
  const code = typeof body === 'object' && body !== null ? Reflect.get(body, 'code') : null
  return typeof code === 'string' ? code : 'internal'
}

interface AuditNote {
  target?: { readonly type: string; readonly id: string }
  detail?: Readonly<Record<string, unknown>>
}

function refused(message: string, fix: string, status: 400 | 403 | 404 | 409 = 400): Response {
  return json({ code: REFUSAL_CODES[status], message, fix }, status)
}

function invitationDays(value: unknown, fallback: number): number | null {
  if (value === undefined) return fallback
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 365
    ? value
    : null
}

function daysFrom(value: unknown, fallback: number | null): number | null | undefined {
  if (value === undefined) return fallback
  if (value === null) return null
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 365
    ? value
    : undefined
}

function expiryFrom(
  input: Record<string, unknown>,
  kind: 'personal' | 'read',
  now: Date,
): string | null | Response {
  const at = input['expiresAt']
  if (at !== undefined) {
    if (input['expiresInDays'] !== undefined) {
      return refused(
        'A token takes expiresInDays or expiresAt, not both.',
        'Send one of them, or neither for the default.',
      )
    }
    const instant = typeof at === 'string' ? Date.parse(at) : Number.NaN
    if (Number.isNaN(instant) || instant <= now.getTime()) {
      return refused(
        'expiresAt is a time of the future, in ISO 8601.',
        'Send a time such as "2027-06-30T00:00:00Z", or expiresInDays instead.',
      )
    }
    return new Date(instant).toISOString()
  }
  const days = daysFrom(
    input['expiresInDays'],
    kind === 'personal' ? PERSONAL_TOKEN_TTL_DAYS : null,
  )
  if (days === undefined) {
    return refused(
      'expiresInDays is a whole number from 1 to 365, or null.',
      `Leave it out for ${PERSONAL_TOKEN_TTL_DAYS} days (a read token: never), or send null for a token that never expires.`,
    )
  }
  return days === null ? null : new Date(now.getTime() + days * 86_400_000).toISOString()
}

async function agentMember(db: D1Database, site: string, userId: string): Promise<boolean> {
  const found = await db
    .prepare(
      `SELECT 1 AS found FROM members AS m JOIN users AS u ON u.id = m.user_id
        WHERE m.site_id = ?1 AND m.user_id = ?2 AND u.kind = 'agent'`,
    )
    .bind(site, userId)
    .first<{ found: number }>()
  return found !== null
}

async function clientName(helpers: OAuthHelpers, clientId: string): Promise<string> {
  try {
    return (await helpers.lookupClient(clientId))?.clientName ?? clientId
  } catch {
    return clientId
  }
}

function deliveryView(row: FailedDelivery) {
  const event = parseHollwareEvent(row.payload)
  return {
    event: row.event,
    kind: row.kind,
    entry:
      event !== null && 'entry' in event
        ? { collection: event.entry.collection, locale: event.entry.locale, slug: event.entry.slug }
        : null,
    subscriber: row.subscriber,
    attempts: row.attempts,
    lastError: row.lastError,
    triedAt: row.triedAt,
    abandonedAt: row.abandonedAt,
  }
}

export function installAdminApi(app: Hono<GatewayEnv>, options: AdminApiOptions): void {
  const latest = latestRelease((input, init) => fetch(input, init))
  const admin =
    (
      action: AuditAction | null,
      handle: (
        c: Context<GatewayEnv>,
        person: Extract<Principal, { kind: 'oauth' }>,
        note: AuditNote,
      ) => Promise<Response>,
      {
        anyone = false,
        everySite = false,
        owner = false,
      }: { readonly anyone?: boolean; readonly everySite?: boolean; readonly owner?: boolean } = {},
    ) =>
    (c: Context<GatewayEnv>) =>
      options.protect(c, async (principal) => {
        const note: AuditNote = {}
        const answer = await (async () => {
          const ours = (await adminClient(options.oauth(c.env.HOLLWARE_PUBLIC_URL), c.env)).clientId
          if (principal.kind !== 'oauth' || principal.clientId !== ours) {
            return refused(
              'Only the admin may do this.',
              'Sign in to the admin at /admin/ and do it there.',
              403,
            )
          }
          if (!anyone && !principal.scopes.includes('schema:admin')) {
            return insufficientScope(['schema:admin'], options.metadataUrl(c))
          }
          if (owner && !principal.scopes.includes('site:owner')) {
            return insufficientScope(['site:owner'], options.metadataUrl(c))
          }
          if (!/^\/v1\/admin\/(?:account|me|version)(?:\/|$)/.test(c.req.path)) {
            const site = options.site(principal.site)
            const created = site && creationOf(site)
            if (created !== undefined)
              try {
                await matchingSite(c.env.DB, siteDb(c.env, principal.site), principal.site, created)
              } catch (error) {
                if (error instanceof HollwareError)
                  return json({ code: error.code, message: error.message, fix: error.fix }, 503)
                throw error
              }
          }
          return handle(c, principal, note)
        })()
        if (action !== null && principal.kind !== 'read') {
          const keys = everySite
            ? (await membershipsOf(connect(c.env.DB), principal.userId)).map((m) => m.site)
            : [principal.site]
          const log = (await options.audit(c, principal))(null)
          const line: AuditLine = {
            action,
            outcome: answer.ok ? 'ok' : answer.status === 403 ? 'denied' : 'failed',
            errorCode: answer.ok ? null : await refusalCode(answer),
            target: note.target ?? null,
            detail: note.detail ?? null,
          }
          for (const key of new Set(keys)) {
            const site = options.site(key)
            if (site !== undefined) await log.write(site, line)
          }
        }
        return answer
      })

  const body = async (c: Context<GatewayEnv>): Promise<Record<string, unknown>> => {
    const value: unknown = await c.req.json().catch(() => null)
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value))
      : {}
  }

  app.get(
    '/v1/admin/me',
    admin(
      null,
      async (c, person) => {
        const db = connect(c.env.DB)
        const [user] = await db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(eq(users.id, person.userId))
        const memberships = await membershipsOf(db, person.userId)
        const sites = memberships.filter((membership) => options.sites.has(membership.site))
        const { results: trashed } = await c.env.DB.prepare(
          'SELECT id, deleted_at FROM sites WHERE deleted_at IS NOT NULL',
        ).all<{ id: string; deleted_at: string }>()
        const owned = new Set(
          memberships.filter((membership) => membership.role === 'owner').map((m) => m.site),
        )
        const trash = trashed
          .filter((row) => owned.has(row.id))
          .map((row) => ({ site: row.id, deletedAt: row.deleted_at }))
        return json({
          user,
          site: person.site,
          scopes: person.scopes,
          signIn: person.person?.signIn ?? null,
          decideWith: person.person?.decideWith ?? null,
          sites,
          trash,
        })
      },
      { anyone: true },
    ),
  )

  app.get(
    '/v1/admin/version',
    admin(
      null,
      async () => {
        const release = await latest(options.clock.now().getTime())
        return json({
          installed: manifest.version,
          latest: release,
          newer: release !== null && isNewer(release, manifest.version),
        })
      },
      { anyone: true },
    ),
  )

  app.post(
    '/v1/admin/preview',
    admin(
      'preview.create',
      async (c, person, note) => {
        const entryId = (await body(c))['entryId']
        if (typeof entryId !== 'string' || !isId('ent', entryId)) {
          return refused('Give the id of an entry.', 'Send { "entryId": "ent_…" }.')
        }
        note.target = { type: 'entry', id: entryId }
        const secret = c.env.HOLLWARE_SECRET
        if (!canSignPreviews(secret)) {
          return json(
            {
              code: 'unavailable',
              message: 'This Hollware cannot make preview links: it has no signing secret.',
              fix: 'Set the Worker secret HOLLWARE_SECRET to at least 32 characters (`hollware deploy` makes one), then try again.',
            },
            503,
          )
        }
        const site = options.site(person.site)
        const found = await contentStore(c.env).findEntryById(person.site, entryId, 'head')
        if (site === undefined || found === null) {
          return refused(
            'This site has no such entry.',
            'Open the entry from its collection in the admin.',
            404,
          )
        }
        const page = pageUrlOf(site, found.entry)
        if (page === null) return json({ expiresAt: null, url: null, embedUrl: null })
        const grants = previewGrantsOf(c.env.DB, options.clock, secret)
        if (grants === null) throw new Error('A secret that signs previews makes grants')
        const link = async (embed: boolean) => {
          const url = new URL(page)
          const minted = await grants.mint({
            site: person.site,
            target: { entry: entryId },
            origin: url.origin,
            createdBy: person.userId,
          })
          url.searchParams.set(PREVIEW_QUERY_PARAM, minted.ticket)
          if (embed) url.searchParams.set(PREVIEW_EMBED_PARAM, '1')
          return { url: url.href, expiresAt: minted.expiresAt }
        }
        const [opened, embedded] = await Promise.all([link(false), link(true)])
        note.detail = { expiresAt: opened.expiresAt }
        return json({ expiresAt: opened.expiresAt, url: opened.url, embedUrl: embedded.url })
      },
      { anyone: true },
    ),
  )

  app.post(
    '/v1/admin/preview/document',
    admin(
      null,
      async (c, person) => {
        const sent = await body(c)
        const entryId = sent['entryId']
        const markdown = sent['markdown']
        if (typeof entryId !== 'string' || !isId('ent', entryId) || typeof markdown !== 'string') {
          return refused(
            'Give the id of an entry and its Markdown.',
            'Send { "entryId": "ent_…", "markdown": "…" }.',
          )
        }
        const site = options.site(person.site)
        const store = contentStore(c.env)
        const found = await store.findEntryById(person.site, entryId, 'head')
        if (site === undefined || found === null) {
          return refused(
            'This site has no such entry.',
            'Open the entry from its collection in the admin.',
            404,
          )
        }
        const processed = await processFor(site, collectionOfEntry(site, found.entry), markdown)
        if (!processed.ok) {
          return json(
            {
              code: 'invalid_input',
              message: 'This Markdown does not make a page yet.',
              fix: 'Keep writing: the preview follows once the Markdown is whole again.',
              violations: processed.violations,
            },
            400,
          )
        }
        const answer = await entryAnswer(
          {
            collection: found.entry.collection,
            locale: found.entry.locale,
            slug: found.entry.slug,
            formats: ['document'],
            published: false,
            related: false,
            references: false,
            outline: false,
            layout: false,
          },
          {
            site,
            principal: person,
            view: 'head',
            store,
            clock: options.clock,
            client: null,
            requestId: crypto.randomUUID(),
            media: mediaOfEnv(c.env, siteDb(c.env, person.site)),
            reader: true,
          },
          {
            entry: found.entry,
            revision: {
              ...found.revision,
              markdown,
              frontmatter: processed.value.frontmatter,
              document: processed.value.document,
            },
          },
        )
        return json(answer)
      },
      { anyone: true },
    ),
  )

  app.post(
    '/v1/admin/presence',
    admin(
      null,
      async (c, person) => {
        const sent = await body(c)
        const entryId = sent['entryId']
        if (typeof entryId !== 'string' || !isId('ent', entryId)) {
          return refused('Give the id of an entry.', 'Send { "entryId": "ent_…" }.')
        }
        const place = { site: person.site, entryId, userId: person.userId }
        if (sent['leaving'] === true) {
          await leavePresence(c.env.DB, place)
          return json({ editors: [] })
        }
        const found = await contentStore(c.env).findEntryById(person.site, entryId, 'head')
        if (found === null) {
          return refused(
            'This site has no such entry.',
            'Open the entry from its collection in the admin.',
            404,
          )
        }
        const [editors, savedBy] = await Promise.all([
          touchPresence(c.env.DB, place, options.clock.now()),
          editorById(c.env.DB, found.revision.actor.userId),
        ])
        return json({
          version: found.entry.version,
          savedAt: found.revision.createdAt,
          savedBy,
          editors,
        })
      },
      { anyone: true },
    ),
  )

  app.get(
    '/v1/admin/tokens',
    admin(null, async (c, person) => {
      const rows = await connect(c.env.DB)
        .select({
          id: tokens.id,
          kind: tokens.kind,
          label: tokens.label,
          scopes: tokens.scopes,
          bounds: tokens.bounds,
          role: members.role,
          user: users.name,
          userId: tokens.userId,
          userKind: users.kind,
          expiresAt: tokens.expiresAt,
          revokedAt: tokens.revokedAt,
          lastUsedAt: tokens.lastUsedAt,
          createdAt: tokens.createdAt,
        })
        .from(tokens)
        .innerJoin(users, eq(users.id, tokens.userId))
        .leftJoin(
          members,
          and(eq(members.userId, tokens.userId), eq(members.siteId, tokens.siteId)),
        )
        .where(eq(tokens.siteId, person.site))
        .orderBy(desc(tokens.createdAt), desc(tokens.id))
      return json({
        tokens: rows.map(({ bounds, role, ...row }) => {
          const granted = boundedGrant(bounds, row.kind, role) ?? {
            scopes: effectiveScopes(role, parseTokenScopes(row.scopes)),
          }
          const refused = typeof granted === 'string'
          const stored: readonly unknown[] =
            bounds === null
              ? parseTokenScopes(row.scopes)
              : (parseTokenBounds(bounds, row.kind)?.scopes ?? [])
          return {
            ...row,
            scopes: refused
              ? []
              : granted.scopes.filter(
                  (scope) =>
                    stored.includes(scope) && (row.kind !== 'read' || scope === 'content:read'),
                ),
            refused,
            refusal: refused ? granted : null,
          }
        }),
      })
    }),
  )

  app.post(
    '/v1/admin/tokens',
    admin('token.create', async (c, person, note) => {
      const input = await body(c)
      const label = typeof input['label'] === 'string' ? input['label'].trim() : ''
      if (label === '' || label.length > 100) {
        return refused(
          'A token needs a label of 1 to 100 characters.',
          'Say what the token is for.',
        )
      }
      const asKind = input['kind']
      const kind: 'personal' | 'read' | null =
        asKind === undefined || asKind === 'personal'
          ? 'personal'
          : asKind === 'read'
            ? 'read'
            : null
      if (kind === null) {
        return refused(
          'kind is "personal" or "read".',
          'Leave it out for a personal token; "read" makes a token that reads published content.',
        )
      }
      const asked =
        kind === 'read'
          ? ['content:read']
          : Array.isArray(input['scopes'])
            ? input['scopes'].filter((s) => typeof s === 'string')
            : []
      const member = input['member']
      if (member !== undefined) {
        if (kind !== 'personal') {
          return refused(
            'An agent member gets a personal token, never a read token.',
            'Leave kind out, or leave member out for a read token of your own.',
          )
        }
        if (
          typeof member !== 'string' ||
          !isId('usr', member) ||
          !(await agentMember(c.env.DB, person.site, member))
        ) {
          return refused(
            'That is no agent member of this site.',
            'Pick an agent from the list of agents, or leave member out for a token of your own.',
            404,
          )
        }
        const beyond = asked.filter(
          (scope) => isScope(scope) && !AGENT_SCOPE_CEILING.includes(scope),
        )
        if (beyond.length > 0) {
          return refused(
            `An agent's token never holds ${beyond.join(', ')}.`,
            `Choose among ${AGENT_SCOPE_CEILING.join(', ')}: an agent writes drafts and asks for review, and a person publishes.`,
            403,
          )
        }
      }
      const scopes = person.scopes.filter((scope) => asked.includes(scope))
      if (scopes.length === 0) {
        return refused(
          'A token needs at least one scope that you have.',
          `Choose among ${person.scopes.join(', ')}.`,
        )
      }
      const now = options.clock.now()
      const expiresAt = expiryFrom(input, kind, now)
      if (expiresAt instanceof Response) return expiresAt
      const secret = kind === 'read' ? generateReadToken() : generatePersonalToken()
      const row = {
        id: newId('tok'),
        kind,
        siteId: person.site,
        userId: typeof member === 'string' ? member : person.userId,
        label,
        hash: await hashPersonalToken(secret),
        scopes: JSON.stringify(scopes),
        expiresAt,
        revokedAt: null,
        lastUsedAt: null,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      }
      try {
        await connect(c.env.DB).insert(tokens).values(row)
      } catch (error) {
        const limit = refusalOf(error)
        if (limit === null) throw error
        return json({ code: limit.code, message: limit.message, fix: limit.fix }, 409)
      }
      note.target = { type: 'token', id: row.id }
      note.detail = {
        kind,
        label,
        scopes,
        expiresAt: row.expiresAt,
        ...(row.userId === person.userId ? {} : { member: row.userId }),
      }
      return json(
        { id: row.id, kind, label, scopes, userId: row.userId, expiresAt: row.expiresAt, secret },
        201,
      )
    }),
  )

  app.post(
    '/v1/admin/tokens/:id/revoke',
    admin('token.revoke', async (c, person, note) => {
      const now = options.clock.now().toISOString()
      const db = connect(c.env.DB)
      const id = c.req.param('id') ?? ''
      note.target = { type: 'token', id }
      const [revoked] = await db
        .update(tokens)
        .set({ revokedAt: now, updatedAt: now })
        .where(and(eq(tokens.siteId, person.site), eq(tokens.id, id), isNull(tokens.revokedAt)))
        .returning({ id: tokens.id })
      if (revoked !== undefined) return json({ id: revoked.id, revokedAt: now })
      const [row] = await db
        .select({ id: tokens.id, revokedAt: tokens.revokedAt })
        .from(tokens)
        .where(and(eq(tokens.siteId, person.site), eq(tokens.id, id)))
      return row === undefined
        ? refused('There is no such token.', 'List the tokens and pick one of them.', 404)
        : json({ id: row.id, revokedAt: row.revokedAt })
    }),
  )

  const invitable = (scopes: readonly Scope[]) =>
    INVITABLE.filter((role) => mayAssign(scopes, role))

  app.get(
    '/v1/admin/people',
    admin(null, async (c, person) => {
      const db = connect(c.env.DB)
      const now = options.clock.now().toISOString()
      const people = await db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          role: members.role,
          kind: users.kind,
          since: members.createdAt,
        })
        .from(members)
        .innerJoin(users, eq(users.id, members.userId))
        .where(eq(members.siteId, person.site))
        .orderBy(members.createdAt, users.id)
      const open = await db
        .select({
          id: invitations.id,
          role: invitations.role,
          email: invitations.email,
          expiresAt: invitations.expiresAt,
          sentAt: invitations.sentAt,
        })
        .from(invitations)
        .where(
          and(
            eq(invitations.siteId, person.site),
            isNull(invitations.usedAt),
            isNull(invitations.revokedAt),
            isNull(invitations.userId),
          ),
        )
        .orderBy(desc(invitations.createdAt))
      return json({
        people,
        invitations: open.map((row) => ({
          ...row,
          status: row.expiresAt > now ? 'waiting' : 'expired',
        })),
        former: await formerPeople(c.env.DB, person.site),
        invite: {
          roles: invitable(person.scopes),
          mail: mailerOf(c) !== null,
        },
      })
    }),
  )

  const answerOf = (change: PeopleChange): Response => {
    switch (change) {
      case 'changed':
      case 'unchanged':
        return json({ outcome: change })
      case 'not_member':
        return refused(
          'That person is no member of this site.',
          'Pick someone from the list of people.',
          404,
        )
      case 'last_owner':
        return refused(
          'A site keeps at least one owner, and this is its last one.',
          'Make another person an owner first, then change this one.',
          409,
        )
      case 'owner_only':
        return refused(
          'Only an owner names, changes or removes an owner.',
          'Ask an owner of the site to do it.',
          403,
        )
      case 'agent':
        return refused(
          'An agent member is an author, and its role does not change.',
          'What an agent may do comes from the agents of its site in the config: change it there.',
          409,
        )
    }
  }

  app.post(
    '/v1/admin/people/role',
    admin('member.role', async (c, person, note) => {
      const input = await body(c)
      const role = input['role']
      const userId = input['userId']
      if (typeof userId !== 'string' || typeof role !== 'string' || !isRole(role)) {
        return refused(
          'Give the userId of a member and a role.',
          `Send { "userId": "usr_…", "role": ${ROLES.map((one) => `"${one}"`).join(' | ')} }.`,
        )
      }
      const now = options.clock.now().toISOString()
      note.target = { type: 'user', id: userId }
      note.detail = { role }
      return answerOf(
        await setRole(c.env.DB, {
          site: person.site,
          userId,
          role,
          now,
          owners: person.scopes.includes('site:owner'),
        }),
      )
    }),
  )

  app.post(
    '/v1/admin/people/remove',
    admin('member.remove', async (c, person, note) => {
      const userId = (await body(c))['userId']
      if (typeof userId !== 'string') {
        return refused('Give the userId of a member.', 'Send { "userId": "usr_…" }.')
      }
      note.target = { type: 'user', id: userId }
      return answerOf(
        await removeMember(c.env.DB, {
          site: person.site,
          userId,
          owners: person.scopes.includes('site:owner'),
        }),
      )
    }),
  )

  app.post(
    '/v1/admin/people/anonymize',
    admin(
      'member.anonymize',
      async (c, person) => {
        const userId = (await body(c))['userId']
        if (typeof userId !== 'string') {
          return refused('Give the userId of a former member.', 'Send { "userId": "usr_…" }.')
        }
        const outcome = await anonymizePerson(c.env, {
          site: person.site,
          userId,
          now: options.clock.now().toISOString(),
        })
        if (outcome === 'member') {
          return refused(
            'That person is still a member of this site.',
            'Remove them from the site first, then anonymize them.',
            409,
          )
        }
        if (outcome === 'not_found') {
          return refused(
            'No former member of this site has that id.',
            'Pick someone from the former members of the site.',
            404,
          )
        }
        return json({ outcome })
      },
      { owner: true },
    ),
  )

  const mailerOf = (c: Context<GatewayEnv>) =>
    c.env.EMAIL === undefined || (c.env.HOLLWARE_EMAIL_FROM ?? '').trim() === ''
      ? null
      : { mailer: c.env.EMAIL, from: c.env.HOLLWARE_EMAIL_FROM }

  const deliver = async (
    c: Context<GatewayEnv>,
    person: Extract<Principal, { kind: 'oauth' }>,
    made: {
      readonly id: string
      readonly secret: string
      readonly expiresAt: string
      readonly role: Exclude<Role, 'owner'>
      readonly email: string | null
    },
    language: unknown,
  ): Promise<Response> => {
    const link = `${options.oauth(c.env.HOLLWARE_PUBLIC_URL).issuer}/setup#invitation=${made.secret}`
    const view = { id: made.id, role: made.role, email: made.email, expiresAt: made.expiresAt }
    const mail = mailerOf(c)
    if (made.email === null || mail === null) return json({ ...view, sent: false, link }, 201)
    const [inviter] = await connect(c.env.DB)
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, person.userId))
    const site = options.site(person.site)
    const sent = await sendInvitation(mail.mailer, mail.from, {
      to: made.email,
      link,
      site: site?.url === null || site?.url === undefined ? person.site : new URL(site.url).host,
      inviter: inviter?.name ?? 'Hollware',
      role: made.role,
      expiresAt: made.expiresAt,
      language: languageOf(language),
    })
    if (sent.outcome !== 'sent') {
      if (sent.outcome === 'failed') {
        options.log?.({
          kind: 'invitation_mail_failed',
          requestId: c.get('requestId'),
          invitation: made.id,
          reason: sent.reason,
        })
      }
      return json({ ...view, sent: false, link }, 201)
    }
    await markSent(connect(c.env.DB), made.id, options.clock.now())
    return json({ ...view, sent: true }, 201)
  }

  app.post(
    '/v1/admin/invitations',
    admin('invitation.create', async (c, person, note) => {
      const input = await body(c)
      const role = input['role']
      const roles = invitable(person.scopes)
      if (typeof role !== 'string' || !roles.some((one) => one === role)) {
        return refused(
          `An invitation is for ${roles.map((one) => `"${one}"`).join(', ')}.`,
          'An owner is made from the list of people, out of a member of the site.',
        )
      }
      const invited = roles.find((one) => one === role) ?? 'reviewer'
      const days = invitationDays(input['days'], INVITATION_DAYS)
      if (days === null)
        return refused('days is a whole number from 1 to 365.', 'Leave it out for 7 days.')
      const asked = input['email']
      const email = typeof asked === 'string' ? emailAddress(asked) : null
      if (email === null) {
        return refused(
          'An invitation names the email address of the person.',
          'Send the address, such as "ada@example.com": it is how Hollware knows them, and they may sign in with it later.',
        )
      }
      const db = connect(c.env.DB)
      const [member] = await db
        .select({ id: users.id })
        .from(members)
        .innerJoin(users, eq(users.id, members.userId))
        .where(and(eq(members.siteId, person.site), eq(users.email, email)))
        .limit(1)
      if (member !== undefined) {
        return refused(
          'That address is already a member of this site.',
          'Change their role in the list of people instead.',
          409,
        )
      }
      const [open] = await db
        .select({ id: invitations.id })
        .from(invitations)
        .where(
          and(
            eq(invitations.siteId, person.site),
            eq(invitations.email, email),
            isNull(invitations.usedAt),
            isNull(invitations.revokedAt),
          ),
        )
        .limit(1)
      if (open !== undefined) {
        return refused(
          'That address already has an invitation to this site.',
          `Renew it (POST /v1/admin/invitations/${open.id}/renew), or revoke it first.`,
          409,
        )
      }
      const made = await createInvitation(db, {
        site: person.site,
        role: invited,
        userId: null,
        now: options.clock.now(),
        days,
        email,
      })
      note.target = { type: 'invitation', id: made.id }
      note.detail = { role: invited, days }
      return deliver(c, person, { ...made, role: invited, email }, input['language'])
    }),
  )

  app.post(
    '/v1/admin/invitations/:id/renew',
    admin('invitation.renew', async (c, person, note) => {
      const id = c.req.param('id') ?? ''
      note.target = { type: 'invitation', id }
      const input = await body(c)
      const days = invitationDays(input['days'], INVITATION_DAYS)
      if (days === null)
        return refused('days is a whole number from 1 to 365.', 'Leave it out for 7 days.')
      const renewed = await renewInvitation(connect(c.env.DB), {
        site: person.site,
        id,
        now: options.clock.now(),
        days,
      })
      if (renewed === null) {
        return refused(
          'There is no open invitation with that id.',
          'List the people of the site and pick an invitation that waits or expired.',
          404,
        )
      }
      const role = renewed.invitation.role
      if (role === 'owner')
        return refused('That invitation is no longer open.', 'Make a new one.', 404)
      return deliver(
        c,
        person,
        {
          id,
          secret: renewed.secret,
          expiresAt: renewed.expiresAt,
          role,
          email: renewed.invitation.email,
        },
        input['language'],
      )
    }),
  )

  app.post(
    '/v1/admin/invitations/:id/revoke',
    admin('invitation.revoke', async (c, person, note) => {
      const id = c.req.param('id') ?? ''
      note.target = { type: 'invitation', id }
      const revoked = await revokeInvitation(connect(c.env.DB), {
        site: person.site,
        id,
        now: options.clock.now(),
      })
      return revoked
        ? json({ outcome: 'revoked' })
        : refused(
            'There is no open invitation with that id.',
            'List the people of the site and pick an invitation that waits or expired.',
            404,
          )
    }),
  )

  app.post(
    '/v1/admin/entries/:id/purge',
    admin(
      'entry.purge',
      async (c, person, note) => {
        const id = c.req.param('id') ?? ''
        note.target = { type: 'entry', id }
        const outcome = await purgeEntry(siteDb(c.env, person.site), c.env.DB, {
          site: person.site,
          entryId: id,
          purgedBy: person.userId,
          now: options.clock.now().toISOString(),
        })
        if (outcome === 'not_found') {
          return refused('This site has no entry with that id.', 'Pick an entry of its trash.', 404)
        }
        if (outcome === 'not_in_trash') {
          return refused(
            'Only an entry in the trash is deleted for ever.',
            'Move it to the trash first; a published one is unpublished before.',
            409,
          )
        }
        if (outcome === 'has_children') {
          return refused(
            'This entry has children, which would be left with no parent.',
            'Delete its children for ever first, or move them under another entry.',
            409,
          )
        }
        return json({ outcome: 'purged' })
      },
      { owner: true },
    ),
  )

  app.get(
    '/v1/admin/agents',
    admin(null, async (c, person) => agentsApi.listAgents(c.env.DB, person.site)),
  )

  app.post(
    '/v1/admin/agents',
    admin('agent.create', async (c, person, note) =>
      agentsApi.createAgent(
        c.env.DB,
        {
          site: person.site,
          name: (await body(c))['name'],
          now: options.clock.now().toISOString(),
        },
        note,
      ),
    ),
  )

  app.delete(
    '/v1/admin/agents/:id',
    admin('agent.remove', async (c, person, note) =>
      agentsApi.removeAgent(
        c.env.DB,
        { site: person.site, id: c.req.param('id') ?? '', now: options.clock.now().toISOString() },
        note,
      ),
    ),
  )

  const delegation = (c: Context<GatewayEnv>): delegations.GrantsDeps => ({
    db: c.env.DB,
    store: contentStore(c.env, { clock: options.clock }),
    now: options.clock.now(),
  })

  app.post(
    '/v1/admin/grants',
    admin(
      'grant.issue',
      async (c, person, note) => delegations.issueGrant(delegation(c), person, await body(c), note),
      { anyone: true },
    ),
  )

  app.post(
    '/v1/admin/changesets/:id/review-grants',
    admin(
      'grant.issue',
      async (c, person, note) =>
        delegations.issueReviewGrant(
          delegation(c),
          person,
          c.req.param('id') ?? '',
          await body(c),
          note,
        ),
      { anyone: true, owner: true },
    ),
  )

  app.get(
    '/v1/admin/agents/deliveries',
    admin(null, async (c, person) =>
      agentsApi.agentDeliveries(siteDb(c.env, person.site), person.site),
    ),
  )

  app.get(
    '/v1/admin/database',
    admin(null, async (c) => {
      const { meta } = await c.env.DB.prepare('SELECT 1').run()
      return json({ bytes: meta.size_after })
    }),
  )

  app.get(
    '/v1/admin/deliveries',
    admin(null, async (c, person) => {
      const rows = await failedDeliveries(
        connect(siteDb(c.env, person.site)),
        person.site,
        DELIVERIES_PAGE,
      )
      return json({ deliveries: rows.map(deliveryView) })
    }),
  )

  app.post(
    '/v1/admin/events/:id/retry',
    admin('event.retry', async (c, person, note) => {
      const id = c.req.param('id') ?? ''
      note.target = { type: 'event', id }
      const db = connect(siteDb(c.env, person.site))
      const again = await sendAgain(db, person.site, id, options.clock.now().toISOString())
      if (again === undefined) {
        return refused(
          'This site has no event with a delivery that failed under that id.',
          'List the deliveries that failed, under Webhooks, and send one of their events.',
          404,
        )
      }
      await enqueue({
        queue: c.env.EVENTS,
        db,
        site: person.site,
        events: [again],
        clock: options.clock,
      })
      return json({ outcome: 'queued' })
    }),
  )

  const filtersOf = (c: Context<GatewayEnv>): ActivityFilters => {
    const filters: Record<string, string> = {}
    for (const name of ['actor', 'action', 'targetType', 'targetId', 'from', 'to'] as const) {
      const value = c.req.query(name)
      if (value !== undefined && value !== '') filters[name] = value
    }
    return filters
  }
  const reading = async (read: () => Promise<Response>): Promise<Response> => {
    try {
      return await read()
    } catch (error) {
      if (error instanceof ActivityInputError) return refused(error.message, error.fix)
      throw error
    }
  }

  app.get(
    '/v1/admin/activity',
    admin(null, async (c, person) =>
      reading(async () => {
        const cursor = c.req.query('cursor')
        const limit = Number(c.req.query('limit') ?? ACTIVITY_PAGE)
        return json(
          await readActivity(c.env.DB, person.site, filtersOf(c), {
            ...(cursor === undefined ? {} : { cursor }),
            limit: Number.isFinite(limit) ? limit : ACTIVITY_PAGE,
          }),
        )
      }),
    ),
  )

  app.get(
    '/v1/admin/activity.csv',
    admin(null, async (c, person) =>
      reading(async () => {
        const rows: string[] = [ACTIVITY_CSV_COLUMNS.join(',')]
        let cursor: string | undefined
        do {
          const page = await readActivity(c.env.DB, person.site, filtersOf(c), {
            ...(cursor === undefined ? {} : { cursor }),
            limit: 500,
          })
          rows.push(...page.lines.map(activityCsvRow))
          cursor = page.nextCursor ?? undefined
        } while (cursor !== undefined && rows.length <= ACTIVITY_CSV_MAX)
        return new Response(`${rows.join('\r\n')}\r\n`, {
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="activity-${person.site}.csv"`,
            'cache-control': 'no-store',
          },
        })
      }),
    ),
  )

  const grantsApi = (c: Context<GatewayEnv>, userId: string) => {
    const oauth = options.oauth(c.env.HOLLWARE_PUBLIC_URL)
    const db = c.env.DB
    let admins: Promise<Set<string>> | undefined
    let imported: Promise<void> | undefined
    const shown = async (grant: GrantSummary) =>
      markedAdmin(grant) || (await (admins ??= adminClientIds(db))).has(String(grant.clientId))
    const isAdmin = async (grant: GrantSummary) => {
      if (await shown(grant)) return true
      await (imported ??= isAdminClient(db, c.env.OAUTH_KV, userId, '').then(() => {
        admins = undefined
      }))
      return shown(grant)
    }
    const openFor = (signIns: SignIns, unclassified?: Set<string>) => async (grant: GrantSummary) =>
      !(await closes(grant.metadata, signIns, () =>
        isAdmin(grant).catch((error: unknown) => {
          if (unclassified === undefined || !isPending(error)) throw error
          unclassified.add(grant.id)
          return false
        }),
      ))
    return { helpers: oauth.authorizationServer.getOAuthApi(c.env), openFor, shown }
  }

  app.get(
    '/v1/admin/account',
    admin(
      null,
      async (c, person) => {
        const passkeys = await passkeySummaries(connect(c.env.DB), person.userId)
        const { helpers, openFor, shown } = grantsApi(c, person.userId)
        const signIns = await signInsOf(connect(c.env.DB), person.userId)
        const unclassified = new Set<string>()
        const grants = await grantsOf(helpers, person.userId, openFor(signIns, unclassified))
        const names = new Map<string, Promise<string>>()
        const nameOf = (clientId: string) =>
          names.get(clientId) ?? names.set(clientId, clientName(helpers, clientId)).get(clientId)
        const apps = await Promise.all(
          grants.map(async (grant) => ({
            grantId: grant.id,
            clientId: grant.clientId,
            name: await nameOf(grant.clientId),
            scopes: grant.scope.filter(isScope),
            site: siteOf(grant.metadata),
            createdAt: new Date(grant.createdAt * 1000).toISOString(),
            admin: unclassified.has(grant.id) ? null : await shown(grant),
          })),
        )
        apps.sort(
          (a, b) => b.createdAt.localeCompare(a.createdAt) || a.grantId.localeCompare(b.grantId),
        )
        const providers = options.auth?.providers ?? []
        const identities = (await identitiesOf(connect(c.env.DB), person.userId)).map(
          (identity) => ({
            ...identity,
            name: providers.find((p) => p.id === identity.provider)?.name ?? identity.provider,
          }),
        )
        return json({
          passkeys,
          apps,
          identities,
          passkeysEnabled: options.auth?.passkeys ?? true,
        })
      },
      { anyone: true },
    ),
  )

  app.post(
    '/v1/admin/account/passkeys/remove',
    admin(
      'passkey.remove',
      async (c, person, note) => {
        const id = (await body(c))['id']
        if (typeof id !== 'string') {
          return refused('Give the id of one of your passkeys.', 'Send { "id": "pky_…" }.')
        }
        note.target = { type: 'passkey', id }
        switch (await removePasskey(c.env.DB, { userId: person.userId, id })) {
          case 'removed':
            return json({ outcome: 'removed', id })
          case 'not_found':
            return refused(
              'You have no such passkey.',
              'List your passkeys and pick one of them.',
              404,
            )
          case 'last':
            return refused(
              'This is your last passkey: without it you could not sign in again.',
              'Add another passkey, or sign in once with an account of a provider, then remove this one.',
              409,
            )
        }
      },
      { anyone: true, everySite: true },
    ),
  )

  const enrolling = (c: Context<GatewayEnv>) => ({
    db: connect(c.env.DB),
    publicUrl: c.env.HOLLWARE_PUBLIC_URL,
    now: options.clock.now(),
  })
  const passkeysOff = () =>
    refused(
      'This Hollware does not sign people in with passkeys.',
      'Sign in with your account of a provider.',
      403,
    )

  app.post(
    '/v1/admin/account/passkeys/options',
    admin(
      null,
      async (c, person) => {
        if (options.auth?.passkeys === false) return passkeysOff()
        const { enrollmentOptions } = await import('../identity/ceremonies.ts')
        return json(await enrollmentOptions(enrolling(c), person.userId))
      },
      { anyone: true },
    ),
  )

  app.post(
    '/v1/admin/account/passkeys/verify',
    admin(
      'passkey.add',
      async (c, person, note) => {
        if (options.auth?.passkeys === false) return passkeysOff()
        const input = await body(c)
        const response = input['response']
        if (typeof response !== 'object' || response === null || Array.isArray(response)) {
          return refused('The body has no passkey.', 'Send the credential as JSON.')
        }
        const { verifyEnrollment } = await import('../identity/ceremonies.ts')
        try {
          const added = await verifyEnrollment(enrolling(c), person.userId, {
            challengeId: typeof input['challengeId'] === 'string' ? input['challengeId'] : '',
            response: JSON.parse(JSON.stringify(response)),
            label: typeof input['label'] === 'string' ? input['label'] : '',
          })
          note.target = { type: 'passkey', id: added.id }
          return json({ outcome: 'added', id: added.id }, 201)
        } catch (error) {
          if (error instanceof HollwareError) return refused(error.message, error.fix)
          throw error
        }
      },
      { anyone: true, everySite: true },
    ),
  )

  app.post(
    '/v1/admin/account/passkeys/rename',
    admin(
      'passkey.rename',
      async (c, person, note) => {
        const sent = await body(c)
        const id = sent['id']
        const label = cleanName(sent['label'])
        if (typeof id !== 'string' || label === null) {
          return refused(
            `Give the id of one of your passkeys, and a label of 1 to ${MAX_NAME_LENGTH} characters.`,
            'Send { "id": "pky_…", "label": "Phone" }.',
          )
        }
        note.target = { type: 'passkey', id }
        if (!(await renamePasskey(connect(c.env.DB), { userId: person.userId, id, label }))) {
          return refused(
            'You have no such passkey.',
            'List your passkeys and pick one of them.',
            404,
          )
        }
        return json({ outcome: 'renamed', id, label })
      },
      { anyone: true, everySite: true },
    ),
  )

  app.post(
    '/v1/admin/account/name',
    admin(
      'account.rename',
      async (c, person, note) => {
        const name = cleanName((await body(c))['name'])
        if (name === null) {
          return refused(
            `Give a name of 1 to ${MAX_NAME_LENGTH} characters.`,
            'Send { "name": "Ada Lovelace" }.',
          )
        }
        note.target = { type: 'user', id: person.userId }
        await renameUser(connect(c.env.DB), person.userId, name)
        return json({ outcome: 'renamed', name })
      },
      { anyone: true, everySite: true },
    ),
  )

  app.post(
    '/v1/admin/account/apps/revoke',
    admin(
      'app.revoke',
      async (c, person, note) => {
        const grantId = (await body(c))['grantId']
        if (typeof grantId !== 'string') {
          return refused('Give the grantId of one of your apps.', 'Send { "grantId": "…" }.')
        }
        note.target = { type: 'grant', id: grantId }
        const { helpers, openFor, shown } = grantsApi(c, person.userId)
        const open = openFor(await signInsOf(connect(c.env.DB), person.userId))
        const [grant] = await everyGrant(
          helpers,
          person.userId,
          async (one) => one.id === grantId && (await open(one)),
        )
        if (grant === undefined) {
          return refused('You connected no such app.', 'List your apps and pick one of them.', 404)
        }
        if (await shown(grant)) {
          return refused(
            'That is this admin: it is not revoked here.',
            'Sign out from the person menu, or sign out everywhere.',
            409,
          )
        }
        await helpers.revokeGrant(grant.id, person.userId)
        note.detail = { clientId: grant.clientId, site: siteOf(grant.metadata) }
        return json({ outcome: 'revoked', grantId: grant.id })
      },
      { anyone: true, everySite: true },
    ),
  )

  app.post(
    '/v1/admin/account/sessions/end',
    admin(
      'session.end_all',
      async (c, person, note) => {
        const ended = await signOutEverywhere(connect(c.env.DB), {
          origins: adminOrigins(c.env),
          userId: person.userId,
          site: person.site,
          at: options.clock.now().toISOString(),
        })
        note.target = { type: 'user', id: person.userId }
        const deferred = await isAdminClient(c.env.DB, c.env.OAUTH_KV, person.userId, '').then(
          () => false,
          () => true,
        )
        note.detail = { sessions: ended, ...(deferred ? { registrationDeferred: true } : {}) }
        return json({ outcome: 'ended', sessions: ended })
      },
      { anyone: true, everySite: true },
    ),
  )
}
