import {
  AGENT_SCOPE_CEILING,
  CHANGESET_REVIEW_SCOPES,
  generateAgentGrant,
  GRANT_SCOPES,
  hashPersonalToken,
  HollwareError,
  isScope,
  newId,
  withImplied,
  type ResolvedSite,
  type Scope,
} from '@hollware/core'
import type { Principal } from '../auth/types.ts'
import { isRole, ROLE_SCOPES } from '../auth/roles.ts'
import { grantSummary } from '../ops/grants.ts'
import type { ContentStore, GrantBudget, GrantRecord } from '../ports.ts'

export const GRANT_DEFAULT_HOURS = 24
export const GRANT_MAX_DAYS = 30
export const INTENT_MAX = 500

const HOUR_MS = 3_600_000
const SEGMENT = /^[a-z0-9][a-z0-9._-]*$/
const WRITES: readonly Scope[] = ['entries:write', 'changesets:write']

const ASKED: readonly Scope[] = ['content:read', ...WRITES]

type Person = Extract<Principal, { kind: 'oauth' }>

export interface GrantsNote {
  target?: { readonly type: string; readonly id: string }
  detail?: Readonly<Record<string, unknown>>
}

export interface GrantsDeps {
  readonly db: D1Database
  readonly store: ContentStore
  readonly site: ResolvedSite | undefined
  readonly now: Date
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
}

function refused(code: string, message: string, fix: string, status: number): Response {
  return json({ code, message, fix }, status)
}

function invalid(message: string, fix: string): Response {
  return refused('invalid_input', message, fix, 400)
}

function stringsOf(value: unknown): string[] | null | undefined {
  if (value === undefined || value === null) return null
  if (!Array.isArray(value) || value.length === 0) return undefined
  return value.every((item) => typeof item === 'string') ? value : undefined
}

function pathOf(path: string): string | null {
  const segments = path.split('/').filter((segment) => segment !== '')
  return segments.length > 0 && segments.every((segment) => SEGMENT.test(segment))
    ? segments.join('/')
    : null
}

function budgetOf(value: unknown): GrantBudget | null {
  const given: unknown = value ?? {}
  if (typeof given !== 'object' || given === null) return null
  const read = (name: string): number | null | undefined => {
    const count: unknown = Reflect.get(given, name)
    if (count === undefined || count === null) return null
    return typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : undefined
  }
  const operations = read('operations')
  const revisions = read('revisions')
  const bytes = read('bytes')
  if (operations === undefined || revisions === undefined || bytes === undefined) return null
  return { operations, revisions, bytes }
}

function expiryOf(value: unknown, now: Date): string | null {
  if (value === undefined || value === null) {
    return new Date(now.getTime() + GRANT_DEFAULT_HOURS * HOUR_MS).toISOString()
  }
  if (typeof value !== 'string') return null
  const at = Date.parse(value)
  if (Number.isNaN(at) || at <= now.getTime()) return null
  if (at > now.getTime() + GRANT_MAX_DAYS * 24 * HOUR_MS) return null
  return new Date(at).toISOString()
}

interface MemberRow {
  readonly id: string
  readonly role: string
  readonly name: string | null
  readonly kind: string
}

async function memberOf(db: D1Database, site: string, user: string): Promise<MemberRow | null> {
  return db
    .prepare(
      `SELECT m.id AS id, m.role AS role, u.name AS name, u.kind AS kind
        FROM members AS m JOIN users AS u ON u.id = m.user_id
        WHERE m.site_id = ?1 AND m.user_id = ?2`,
    )
    .bind(site, user)
    .first<MemberRow>()
}

export async function issueGrant(
  deps: GrantsDeps,
  person: Person,
  body: Readonly<Record<string, unknown>>,
  note: GrantsNote,
): Promise<Response> {
  const { db, now } = deps
  const site = person.site
  const agentId = body['agent']
  const agent = typeof agentId === 'string' ? await memberOf(db, site, agentId) : null
  if (agent === null || agent.kind !== 'agent' || typeof agentId !== 'string') {
    return refused(
      'not_found',
      'That is no agent member of this site.',
      'Pick an agent from the list of agents.',
      404,
    )
  }
  const issuer = await memberOf(db, site, person.userId)
  if (issuer === null || issuer.kind !== 'person') {
    return refused('forbidden', 'Only a person of the site issues a grant.', 'Sign in as one.', 403)
  }
  const intent = typeof body['intent'] === 'string' ? body['intent'].trim() : ''
  if (intent.length === 0 || intent.length > INTENT_MAX) {
    return invalid(
      `A grant says what it is for in 1 to ${INTENT_MAX} characters.`,
      'Send intent, such as "Translate the guides into Spanish".',
    )
  }
  const asked = body['scopes'] ?? ASKED
  if (
    !Array.isArray(asked) ||
    asked.length === 0 ||
    !asked.every(
      (scope) => typeof scope === 'string' && isScope(scope) && GRANT_SCOPES.includes(scope),
    )
  ) {
    return invalid(
      `A grant holds scopes among ${GRANT_SCOPES.join(', ')}.`,
      'Send scopes such as ["entries:write"], or leave them out for entries and ChangeSets.',
    )
  }
  const ceiling = withImplied(AGENT_SCOPE_CEILING)
  const role = isRole(agent.role) ? ROLE_SCOPES[agent.role] : []
  const scopes = withImplied(asked.filter(isScope)).filter(
    (scope) =>
      GRANT_SCOPES.includes(scope) &&
      person.scopes.includes(scope) &&
      role.includes(scope) &&
      ceiling.includes(scope),
  )
  if (!scopes.some((scope) => WRITES.includes(scope))) {
    return refused(
      'insufficient_scope',
      'Neither you nor the agent may write entries or ChangeSets here, so the grant would hold nothing.',
      'Ask an owner for a role that writes entries, for you or for the agent.',
      403,
    )
  }
  if (body['locales'] !== undefined) {
    return invalid(
      'A grant reaches its collections and paths in every locale: it takes no locales.',
      'Leave locales out, and bound the grant by collections or paths.',
    )
  }
  const collections = stringsOf(body['collections'])
  const known = new Set(
    [...(deps.site?.collections.keys() ?? [])].map((name) => name.split('@')[0]),
  )
  if (collections === undefined || collections?.some((name) => !known.has(name)) === true) {
    return invalid(
      'A grant names collections of this site, or none for every one.',
      `Name collections among ${[...known].join(', ')}.`,
    )
  }
  const given = stringsOf(body['paths'])
  const paths = given === null ? null : given?.map(pathOf)
  if (paths === undefined || paths?.some((path) => path === null) === true) {
    return invalid(
      'A grant names paths such as /docs, or none for every one.',
      'Send paths of lowercase segments joined by slashes.',
    )
  }
  const expiresAt = expiryOf(body['expiresAt'], now)
  if (expiresAt === null) {
    return invalid(
      `A grant expires after it is issued, at most ${GRANT_MAX_DAYS} days later.`,
      `Send expiresAt as an ISO time within ${GRANT_MAX_DAYS} days, or leave it out for ${GRANT_DEFAULT_HOURS} hours.`,
    )
  }
  const budget = budgetOf(body['budget'])
  if (budget === null) {
    return invalid(
      'A budget counts operations, revisions and bytes in whole numbers above zero.',
      'Send budget such as { "revisions": 20 }, and leave out what has no limit.',
    )
  }
  const record: GrantRecord = {
    id: newId('agt'),
    kind: 'delegation',
    agentUserId: agentId,
    agent: agent.name ?? agentId,
    issuedBy: person.userId,
    intent,
    scopes,
    collections,
    paths: paths === null ? null : paths.filter((path) => path !== null),
    expiresAt,
    budget,
    issuedAt: now.toISOString(),
  }
  try {
    await deps.store.recordGrant(site, record)
  } catch (error) {
    if (error instanceof HollwareError && error.code === 'limit_reached') {
      return refused(error.code, error.message, error.fix, 409)
    }
    throw error
  }
  const token = await insertGrant(
    deps,
    site,
    record,
    { member: agent.id, issuer: issuer.id },
    JSON.stringify({ collections: record.collections, paths: record.paths, budget }),
  )
  const at = now.toISOString()
  note.target = { type: 'grant', id: record.id }
  note.detail = { agent: agentId, scopes, expiresAt }
  const summary = grantSummary(
    { ...record, revokedAt: null, used: { operations: 0, revisions: 0, bytes: 0 } },
    at,
  )
  return json({ grant: summary, token }, 201)
}

async function insertGrant(
  deps: GrantsDeps,
  site: string,
  record: GrantRecord,
  ids: { readonly member: string; readonly issuer: string },
  limits: string,
): Promise<string> {
  const token = generateAgentGrant()
  const at = deps.now.toISOString()
  try {
    await deps.db
      .prepare(
        `INSERT INTO agent_grants (id, site_id, user_id, agent, review_id, hash, scopes, expires_at,
          kind, member_id, issued_by, issuer_member_id, intent, limits, changeset_id, generation,
          changeset_hash, created_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?18)`,
      )
      .bind(
        record.id,
        site,
        record.agentUserId,
        record.agent,
        record.target?.review ?? null,
        await hashPersonalToken(token),
        JSON.stringify(record.scopes),
        record.expiresAt,
        record.kind,
        ids.member,
        record.issuedBy,
        ids.issuer,
        record.intent,
        limits,
        record.target?.changeset ?? null,
        record.target?.generation ?? null,
        record.target?.hash ?? null,
        at,
      )
      .run()
  } catch (error) {
    await deps.store.revokeGrant(site, record.id, at)
    throw error
  }
  return token
}

export async function issueReviewGrant(
  deps: GrantsDeps,
  person: Person,
  changesetId: string,
  body: Readonly<Record<string, unknown>>,
  note: GrantsNote,
): Promise<Response> {
  const { db, now } = deps
  const site = person.site
  const decider = person.person
  if (
    decider === undefined ||
    (decider.decideWith !== null && !decider.decideWith.includes(decider.signIn))
  ) {
    return refused(
      'insufficient_scope',
      'Only a person signed in to the admin as auth.decideWith asks may ask an agent to review a ChangeSet.',
      'Sign in to the admin as auth.decideWith asks, then ask again.',
      403,
    )
  }
  const agentId = body['agent']
  const agent = typeof agentId === 'string' ? await memberOf(db, site, agentId) : null
  if (agent === null || agent.kind !== 'agent' || typeof agentId !== 'string') {
    return refused(
      'not_found',
      'That is no agent member of this site.',
      'Pick an agent from the list of agents.',
      404,
    )
  }
  const issuer = await memberOf(db, site, person.userId)
  if (issuer === null || issuer.kind !== 'person') {
    return refused('forbidden', 'Only a person of the site issues a grant.', 'Sign in as one.', 403)
  }
  const changeset = await deps.store.findChangeset(site, changesetId)
  const review =
    changeset === null ? null : await deps.store.pendingChangesetReview(site, changesetId)
  if (
    changeset === null ||
    changeset.status !== 'open' ||
    review === null ||
    review.generation !== changeset.generation
  ) {
    return refused(
      'not_found',
      `The ChangeSet ${changesetId} has no review pending at its generation.`,
      'Ask for the review of the ChangeSet first, then ask an agent to review it.',
      404,
    )
  }
  const role = isRole(agent.role) ? ROLE_SCOPES[agent.role] : []
  const ceiling = withImplied(AGENT_SCOPE_CEILING)
  const scopes = CHANGESET_REVIEW_SCOPES.filter(
    (scope) => person.scopes.includes(scope) && role.includes(scope) && ceiling.includes(scope),
  )
  if (!scopes.includes('review:comment')) {
    return refused(
      'insufficient_scope',
      'Neither you nor the agent may comment on reviews here, so the agent could record no evidence.',
      'Ask an owner for a role that comments on reviews, for you or for the agent.',
      403,
    )
  }
  const expiresAt = expiryOf(body['expiresAt'], now)
  if (expiresAt === null) {
    return invalid(
      `A grant expires after it is issued, at most ${GRANT_MAX_DAYS} days later.`,
      `Send expiresAt as an ISO time within ${GRANT_MAX_DAYS} days, or leave it out for ${GRANT_DEFAULT_HOURS} hours.`,
    )
  }
  const budget = { operations: null, revisions: null, bytes: null }
  const record: GrantRecord = {
    id: newId('agt'),
    kind: 'changeset_review',
    agentUserId: agentId,
    agent: agent.name ?? agentId,
    issuedBy: person.userId,
    intent: `Review the ChangeSet ${changesetId}`,
    scopes,
    collections: null,
    paths: null,
    expiresAt,
    budget,
    issuedAt: now.toISOString(),
    target: {
      changeset: changesetId,
      review: review.id,
      generation: review.generation,
      hash: review.hash,
    },
  }
  await deps.store.recordGrant(site, record)
  const token = await insertGrant(
    deps,
    site,
    record,
    { member: agent.id, issuer: issuer.id },
    JSON.stringify({ collections: null, paths: null, budget }),
  )
  note.target = { type: 'grant', id: record.id }
  note.detail = { agent: agentId, changeset: changesetId, generation: review.generation }
  const summary = grantSummary(
    { ...record, revokedAt: null, used: { operations: 0, revisions: 0, bytes: 0 } },
    now.toISOString(),
  )
  return json({ grant: summary, token }, 201)
}
