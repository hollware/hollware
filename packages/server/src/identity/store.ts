import { newId } from '@hollware/core'
import { and, desc, eq, gt, gte, isNotNull, isNull, lt, lte, or, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../db/d1.ts'
import { oneOf } from '../db/lists.ts'
import { isRole, legacyRoleOf, type Role } from '../auth/roles.ts'
import {
  agentGrants,
  previewGrants,
  authChallenges,
  adminSignOuts,
  identities,
  invitations,
  members,
  passkeys,
  sessions,
  tokens,
  users,
} from '../db/schema.ts'
import type { SignIns } from '../oauth/grants.ts'
import type { Clock } from '../ports.ts'
import { hashSecret, newSecret } from './secrets.ts'

export type { Role }

export interface Invitation {
  readonly id: string
  readonly site: string
  readonly role: Role
  readonly userId: string | null
  readonly email: string | null
  readonly sentAt: string | null
}

export type ChallengePurpose = 'register' | 'authenticate' | 'federate' | 'enroll' | 'accept'

const INVITATION = {
  id: invitations.id,
  site: invitations.siteId,
  role: invitations.role,
  userId: invitations.userId,
  email: invitations.email,
  sentAt: invitations.sentAt,
}

function waiting(at: string) {
  return and(
    isNull(invitations.usedAt),
    isNull(invitations.revokedAt),
    gt(invitations.expiresAt, at),
  )
}

function roleOf(value: string): Role {
  if (isRole(value)) return value
  throw new Error(`A role of ${value} is no role the schema allows`)
}

export async function createInvitation(
  db: Db,
  input: { site: string; role: Role; now: Date; days: number } & (
    | { userId: string; email?: never }
    | { userId: null; email: string }
  ),
): Promise<{ id: string; secret: string; expiresAt: string }> {
  const secret = newSecret('hw_inv')
  const id = newId('inv')
  const now = input.now.toISOString()
  const expiresAt = new Date(input.now.getTime() + input.days * 86_400_000).toISOString()
  await db.insert(invitations).values({
    id,
    siteId: input.site,
    hash: await hashSecret(secret),
    role: input.role,
    userId: input.userId,
    expiresAt,
    usedAt: null,
    createdAt: now,
    updatedAt: now,
    email: input.email ?? null,
  })
  return { id, secret, expiresAt }
}

export async function findInvitation(
  db: Db,
  secret: string,
  now: Date,
): Promise<Invitation | null> {
  const [row] = await db
    .select(INVITATION)
    .from(invitations)
    .where(and(eq(invitations.hash, await hashSecret(secret)), waiting(now.toISOString())))
    .limit(1)
  return row === undefined ? null : { ...row, role: roleOf(row.role) }
}

export async function revokeInvitation(
  db: Db,
  input: { site: string; id: string; now: Date },
): Promise<boolean> {
  const at = input.now.toISOString()
  const rows = await db
    .update(invitations)
    .set({ revokedAt: at, updatedAt: at })
    .where(
      and(
        eq(invitations.id, input.id),
        eq(invitations.siteId, input.site),
        isNull(invitations.usedAt),
        isNull(invitations.revokedAt),
      ),
    )
    .returning({ id: invitations.id })
  return rows.length === 1
}

export async function renewInvitation(
  db: Db,
  input: { site: string; id: string; now: Date; days: number },
): Promise<{ secret: string; expiresAt: string; invitation: Invitation } | null> {
  const secret = newSecret('hw_inv')
  const at = input.now.toISOString()
  const expiresAt = new Date(input.now.getTime() + input.days * 86_400_000).toISOString()
  const [row] = await db
    .update(invitations)
    .set({ hash: await hashSecret(secret), expiresAt, sentAt: null, updatedAt: at })
    .where(
      and(
        eq(invitations.id, input.id),
        eq(invitations.siteId, input.site),
        isNull(invitations.usedAt),
        isNull(invitations.revokedAt),
        isNull(invitations.userId),
      ),
    )
    .returning(INVITATION)
  return row === undefined
    ? null
    : { secret, expiresAt, invitation: { ...row, role: roleOf(row.role) } }
}

export async function markSent(db: Db, id: string, now: Date): Promise<void> {
  const at = now.toISOString()
  await db.update(invitations).set({ sentAt: at, updatedAt: at }).where(eq(invitations.id, id))
}

export async function redeemInvitation(db: Db, id: string, now: Date): Promise<boolean> {
  const at = now.toISOString()
  const rows = await db
    .update(invitations)
    .set({ usedAt: at, updatedAt: at })
    .where(and(eq(invitations.id, id), waiting(at)))
    .returning({ id: invitations.id })
  return rows.length === 1
}

export async function saveChallenge(
  db: Db,
  input: {
    challenge: string
    purpose: ChallengePurpose
    invitationId: string | null
    userId: string | null
    now: Date
    provider?: string
    nonce?: string
    codeVerifier?: string
    returnTo?: string | null
  },
): Promise<string> {
  const id = newId('chl')
  const now = input.now.toISOString()
  await db.insert(authChallenges).values({
    id,
    challenge: input.challenge,
    purpose: input.purpose,
    invitationId: input.invitationId,
    userId: input.userId,
    expiresAt: new Date(input.now.getTime() + 300_000).toISOString(),
    createdAt: now,
    updatedAt: now,
    provider: input.provider ?? null,
    nonce: input.nonce ?? null,
    codeVerifier: input.codeVerifier ?? null,
    returnTo: input.returnTo ?? null,
  })
  return id
}

export async function takeChallenge(
  db: Db,
  input: { id: string; purpose: ChallengePurpose; now: Date },
) {
  const [row] = await db.delete(authChallenges).where(eq(authChallenges.id, input.id)).returning()
  if (row === undefined || row.purpose !== input.purpose) return null
  if (row.expiresAt <= input.now.toISOString()) return null
  return row
}

export async function passkeysOf(db: Db, userId: string) {
  return db.select().from(passkeys).where(eq(passkeys.userId, userId))
}

export async function findPasskey(db: Db, credentialId: string) {
  const [row] = await db
    .select()
    .from(passkeys)
    .where(eq(passkeys.credentialId, credentialId))
    .limit(1)
  return row ?? null
}

export async function touchPasskey(db: Db, id: string, counter: number, now: Date) {
  const at = now.toISOString()
  await db
    .update(passkeys)
    .set({ counter, lastUsedAt: at, updatedAt: at })
    .where(eq(passkeys.id, id))
}

export async function createUser(
  db: Db,
  input: {
    id: string
    name: string
    role: Role
    site: string
    now: Date
    email: string
    verified: boolean
  },
): Promise<void> {
  const at = input.now.toISOString()
  await db.batch([
    db.insert(users).values({
      id: input.id,
      name: input.name,
      role: legacyRoleOf(input.role),
      createdAt: at,
      updatedAt: at,
      email: input.email,
      emailVerifiedAt: input.verified ? at : null,
    }),
    db.insert(members).values({
      id: newId('mbr'),
      siteId: input.site,
      userId: input.id,
      role: input.role,
      createdAt: at,
      updatedAt: at,
    }),
  ])
}

export async function addMember(
  db: Db,
  input: { site: string; userId: string; role: Role; now: Date },
): Promise<void> {
  const at = input.now.toISOString()
  await db
    .insert(members)
    .values({
      id: newId('mbr'),
      siteId: input.site,
      userId: input.userId,
      role: input.role,
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoNothing()
}

export async function findIdentity(
  db: Db,
  provider: string,
  subject: string,
): Promise<{ readonly userId: string } | null> {
  const [row] = await db
    .select({ userId: identities.userId })
    .from(identities)
    .where(and(eq(identities.provider, provider), eq(identities.subject, subject)))
    .limit(1)
  return row ?? null
}

export async function linkIdentity(
  db: Db,
  input: { userId: string; provider: string; subject: string; email: string | null; now: Date },
): Promise<void> {
  const at = input.now.toISOString()
  await db
    .insert(identities)
    .values({
      id: newId('idn'),
      userId: input.userId,
      provider: input.provider,
      subject: input.subject,
      email: input.email,
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoNothing()
}

export async function signInsOf(db: Db, userId: string): Promise<SignIns> {
  const [row] = await db
    .select({ since: users.signInsSince, adminSince: users.adminSignInsSince })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
  return { since: row?.since ?? null, adminSince: row?.adminSince ?? null }
}

export async function userWithAddress(
  db: Db,
  email: string,
): Promise<{ readonly id: string } | null> {
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)
  return row ?? null
}

export interface ClosedSignIns {
  readonly passkeys: number
  readonly sessions: number
  readonly tokens: number
}

export interface LinkedIdentity {
  readonly provider: string
  readonly subject: string
}

export interface Closing {
  readonly clock: Clock
  readonly endDelegations: (site: string, ids: readonly string[], at: string) => Promise<void>
  readonly closed: (userId: string, ways: ClosedSignIns) => Promise<void>
  readonly endApps: (userId: string, since: string) => Promise<void>
}

export async function proveAddress(
  db: Db,
  input: { readonly userId: string; readonly email: string; readonly identity: LinkedIdentity },
  closing: Closing,
): Promise<void> {
  const { userId, email, identity } = input
  const unproved = and(eq(users.id, userId), eq(users.email, email), isNull(users.emailVerifiedAt))
  const still = sql`exists (select 1 from ${users} where ${unproved})`
  for (;;) {
    if (await heldByAnother(db, userId, identity)) {
      throw new Error('The account of the provider belongs to another person')
    }
    const now = closing.clock.now().toISOString()
    const open = await db
      .select({ site: agentGrants.siteId, id: agentGrants.id })
      .from(agentGrants)
      .where(and(delegatedBy(userId, now), still))
    for (const [site, given] of Map.groupBy(open, (one) => one.site)) {
      const ids = given.map(({ id }) => id)
      await closing.endDelegations(site, ids, now)
    }
    if (open.length > 0) {
      const ids = open.map(({ id }) => id)
      await db
        .update(agentGrants)
        .set({ revokedAt: now, updatedAt: now })
        .where(and(oneOf(agentGrants.id, ids), isNull(agentGrants.revokedAt)))
    }
    const [waiting] = await db.select({ id: users.id }).from(users).where(unproved)
    if (waiting === undefined) return
    const at = closing.clock.now().toISOString()
    const closed = await closeSignIns(db, { userId, identity, unproved, at })
    if (closed !== null) {
      await closing.closed(userId, closed)
      return closing.endApps(userId, at)
    }
  }
}

async function heldByAnother(db: Db, userId: string, identity: LinkedIdentity): Promise<boolean> {
  const known = await findIdentity(db, identity.provider, identity.subject)
  return known !== null && known.userId !== userId
}

function delegatedBy(userId: string, at: string): SQL | undefined {
  return and(
    eq(agentGrants.issuedBy, userId),
    isNull(agentGrants.revokedAt),
    gt(agentGrants.expiresAt, at),
  )
}

async function closeSignIns(
  db: Db,
  input: {
    readonly userId: string
    readonly identity: LinkedIdentity
    readonly unproved: SQL | undefined
    readonly at: string
  },
): Promise<ClosedSignIns | null> {
  const { userId, identity, unproved, at } = input
  const left = delegatedBy(userId, at)
  const ready = sql`exists (select 1 from ${users} where ${unproved}) and not exists (select 1 from ${agentGrants} where ${left})`
  const linked = and(
    eq(identities.userId, userId),
    eq(identities.provider, identity.provider),
    eq(identities.subject, identity.subject),
  )
  const revoked = { revokedAt: at, updatedAt: at }
  const [keys, open, personal, , , proved] = await db.batch([
    db
      .delete(passkeys)
      .where(and(eq(passkeys.userId, userId), ready))
      .returning({ id: passkeys.id }),
    db
      .delete(sessions)
      .where(and(eq(sessions.userId, userId), ready))
      .returning({
        live: sql<number>`${sessions.expiresAt} > ${at} and ${sessions.createdAt} >= coalesce((select ${users.adminSignInsSince} from ${users} where ${users.id} = ${userId}), '')`,
      }),
    db
      .update(tokens)
      .set(revoked)
      .where(
        and(
          eq(tokens.userId, userId),
          eq(tokens.kind, 'personal'),
          isNull(tokens.revokedAt),
          ready,
        ),
      )
      .returning({ expiresAt: tokens.expiresAt }),
    db.delete(authChallenges).where(and(eq(authChallenges.userId, userId), ready)),
    db.insert(identities).select(
      db
        .select({
          id: sql`${newId('idn')}`.as('id'),
          userId: users.id,
          provider: sql`${identity.provider}`.as('provider'),
          subject: sql`${identity.subject}`.as('subject'),
          email: users.email,
          createdAt: sql`${at}`.as('created_at'),
          updatedAt: sql`${at}`.as('updated_at'),
        })
        .from(users)
        .where(and(unproved, ready, sql`not exists (select 1 from ${identities} where ${linked})`)),
    ),
    db
      .update(users)
      .set({ emailVerifiedAt: at, signInsSince: at, updatedAt: at })
      .where(and(unproved, ready))
      .returning({ id: users.id }),
  ])
  if (proved.length === 0) return null
  const live = (rows: readonly { readonly expiresAt: string | null }[]) =>
    rows.filter(({ expiresAt }) => expiresAt === null || expiresAt > at).length
  return {
    passkeys: keys.length,
    sessions: open.filter(({ live }) => live === 1).length,
    tokens: live(personal),
  }
}

export async function giveEmail(db: Db, userId: string, email: string, now: Date): Promise<void> {
  const at = now.toISOString()
  const holder = await userWithAddress(db, email)
  if (holder !== null && holder.id !== userId) return
  await db
    .update(users)
    .set({ email, emailVerifiedAt: at, updatedAt: at })
    .where(and(eq(users.id, userId), or(isNull(users.email), isNull(users.emailVerifiedAt))))
}

export async function invitationsFor(db: Db, email: string, now: Date): Promise<Invitation[]> {
  const rows = await db
    .select(INVITATION)
    .from(invitations)
    .where(and(eq(invitations.email, email), waiting(now.toISOString())))
    .orderBy(desc(invitations.createdAt), invitations.id)
  return rows.map((row) => ({ ...row, role: roleOf(row.role) }))
}

export interface IdentitySummary {
  readonly id: string
  readonly provider: string
  readonly email: string | null
  readonly createdAt: string
}

export async function identitiesOf(db: Db, userId: string): Promise<IdentitySummary[]> {
  return db
    .select({
      id: identities.id,
      provider: identities.provider,
      email: identities.email,
      createdAt: identities.createdAt,
    })
    .from(identities)
    .where(eq(identities.userId, userId))
    .orderBy(identities.createdAt, identities.id)
}

export async function addPasskey(
  db: Db,
  input: {
    userId: string
    credentialId: string
    publicKey: string
    counter: number
    transports: readonly string[]
    label: string
    now: Date
  },
): Promise<string> {
  const at = input.now.toISOString()
  const id = newId('pky')
  await db.insert(passkeys).values({
    id,
    userId: input.userId,
    credentialId: input.credentialId,
    publicKey: input.publicKey,
    counter: input.counter,
    transports: JSON.stringify(input.transports),
    label: input.label,
    lastUsedAt: null,
    createdAt: at,
    updatedAt: at,
  })
  return id
}

export async function createSession(
  db: Db,
  input: { userId: string; now: Date; hours: number; method: string },
): Promise<{ secret: string; expiresAt: string }> {
  const secret = newSecret('hw_ses')
  const at = input.now.toISOString()
  const expiresAt = new Date(input.now.getTime() + input.hours * 3_600_000).toISOString()
  await db.insert(sessions).values({
    id: newId('ses'),
    userId: input.userId,
    hash: await hashSecret(secret),
    expiresAt,
    method: input.method,
    createdAt: at,
    updatedAt: at,
  })
  return { secret, expiresAt }
}

export async function findSession(db: Db, secret: string, now: Date) {
  const [row] = await db
    .select({
      userId: sessions.userId,
      name: users.name,
      method: sessions.method,
      createdAt: sessions.createdAt,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.hash, await hashSecret(secret)),
        gt(sessions.expiresAt, now.toISOString()),
        or(isNull(users.adminSignInsSince), gte(sessions.createdAt, users.adminSignInsSince)),
      ),
    )
    .limit(1)
  return row ?? null
}

export interface PasskeySummary {
  readonly id: string
  readonly label: string
  readonly createdAt: string
  readonly lastUsedAt: string | null
}

export async function passkeySummaries(db: Db, userId: string): Promise<PasskeySummary[]> {
  return db
    .select({
      id: passkeys.id,
      label: passkeys.label,
      createdAt: passkeys.createdAt,
      lastUsedAt: passkeys.lastUsedAt,
    })
    .from(passkeys)
    .where(eq(passkeys.userId, userId))
    .orderBy(passkeys.createdAt, passkeys.id)
}

export const MAX_NAME_LENGTH = 100

export function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const clean = value.trim().replace(/\s+/g, ' ')
  // oxlint-disable-next-line no-control-regex -- control characters are what it refuses
  if (clean === '' || clean.length > MAX_NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(clean)) {
    return null
  }
  return clean
}

export async function renameUser(db: Db, userId: string, name: string): Promise<void> {
  await db.update(users).set({ name }).where(eq(users.id, userId))
}

export async function renamePasskey(
  db: Db,
  input: { readonly userId: string; readonly id: string; readonly label: string },
): Promise<boolean> {
  const renamed = await db
    .update(passkeys)
    .set({ label: input.label })
    .where(and(eq(passkeys.id, input.id), eq(passkeys.userId, input.userId)))
    .returning({ id: passkeys.id })
  return renamed.length === 1
}

export type PasskeyRemoval = 'removed' | 'not_found' | 'last'

export async function removePasskey(
  db: D1Database,
  input: { readonly userId: string; readonly id: string },
): Promise<PasskeyRemoval> {
  const result = await db
    .prepare(
      `DELETE FROM passkeys WHERE id = ?1 AND user_id = ?2
       AND ((SELECT count(*) FROM passkeys WHERE user_id = ?2) > 1
         OR EXISTS (SELECT 1 FROM identities WHERE user_id = ?2))`,
    )
    .bind(input.id, input.userId)
    .run()
  if (result.meta.changes === 1) return 'removed'
  const mine = await db
    .prepare('SELECT 1 AS found FROM passkeys WHERE id = ?1 AND user_id = ?2')
    .bind(input.id, input.userId)
    .first<{ found: number }>()
  return mine === null ? 'not_found' : 'last'
}

export async function endSession(db: Db, secret: string): Promise<string | null> {
  const [ended] = await db
    .delete(sessions)
    .where(eq(sessions.hash, await hashSecret(secret)))
    .returning({ userId: sessions.userId })
  return ended?.userId ?? null
}

export async function signOutEverywhere(
  db: Db,
  input: {
    readonly origins?: string
    readonly userId: string
    readonly site: string
    readonly at: string
  },
): Promise<number> {
  const { userId, site, at } = input
  const latest = sql`(select ${users.adminSignInsSince} from ${users} where ${users.id} = ${userId})`
  const [[live], , ,] = await db.batch([
    db
      .select({ sessions: sql<number>`count(*)` })
      .from(sessions)
      .where(
        and(
          eq(sessions.userId, userId),
          gt(sessions.expiresAt, at),
          gte(sessions.createdAt, sql`coalesce(${latest}, '')`),
          lt(sessions.createdAt, sql`max(coalesce(${latest}, ''), ${at})`),
        ),
      ),
    db
      .update(users)
      .set({
        adminSignInsSince: sql`max(coalesce(${users.adminSignInsSince}, ''), ${at})`,
        updatedAt: sql`max(${users.updatedAt}, ${at})`,
      })
      .where(eq(users.id, userId)),
    db.delete(sessions).where(and(eq(sessions.userId, userId), lt(sessions.createdAt, latest))),
    db
      .insert(adminSignOuts)
      .values({
        id: newId('anm'),
        siteId: site,
        userId,
        closedBefore: latest,
        origins: input.origins ?? null,
        createdAt: at,
        updatedAt: at,
      })
      .onConflictDoUpdate({
        target: adminSignOuts.userId,
        set: {
          id: sql`excluded.id`,
          siteId: site,
          closedBefore: sql`excluded.closed_before`,
          origins: sql`case when ${adminSignOuts.origins} is null then excluded.origins when excluded.origins is null or excluded.origins=${adminSignOuts.origins} then ${adminSignOuts.origins} else ${adminSignOuts.origins} || ' ' || excluded.origins end`,
          cursor: null,
          pass: 0,
          createdAt: sql`max(${adminSignOuts.createdAt},${at})`,
          updatedAt: sql`max(${adminSignOuts.updatedAt}, ${at})`,
        },
      }),
  ])
  return live?.sessions ?? 0
}

export async function membershipsOf(
  db: Db,
  userId: string,
): Promise<readonly { readonly site: string; readonly role: Role }[]> {
  const rows = await db
    .select({ site: members.siteId, role: members.role })
    .from(members)
    .where(eq(members.userId, userId))
    .orderBy(members.createdAt, members.siteId)
  return rows.map((row) => ({ site: row.site, role: roleOf(row.role) }))
}

export async function dropExpired(db: Db, now: Date): Promise<void> {
  const at = now.toISOString()
  await db.batch([
    db.delete(sessions).where(lte(sessions.expiresAt, at)),
    db.delete(authChallenges).where(lte(authChallenges.expiresAt, at)),
    db
      .delete(agentGrants)
      .where(or(lte(agentGrants.expiresAt, at), isNotNull(agentGrants.revokedAt))),
    db.delete(previewGrants).where(lte(previewGrants.expiresAt, at)),
  ])
}

export async function waitingInvitation(db: Db, id: string, now: Date): Promise<Invitation | null> {
  const [row] = await db
    .select(INVITATION)
    .from(invitations)
    .where(and(eq(invitations.id, id), waiting(now.toISOString())))
    .limit(1)
  return row === undefined ? null : { ...row, role: roleOf(row.role) }
}
