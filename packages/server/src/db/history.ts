import type { Verdict } from '@hollware/core'
import { and, desc, eq, isNull, or, lt, sql } from 'drizzle-orm'

import type { HistoryRevision, RevisionUnits } from '../ports.ts'
import type { Db } from './d1.ts'
import { publications, revisions, revisionSections } from './site-schema.ts'

const COLUMNS = {
  id: revisions.id,
  entryId: revisions.entryId,
  createdAt: revisions.createdAt,
  actorKind: revisions.actorKind,
  actorUserId: revisions.actorUserId,
  actorMeta: revisions.actorMeta,
  frontmatter: revisions.frontmatter,
  wordCount: revisions.wordCount,
  verdict: revisions.verdict,
  published: sql<number>`exists (select 1 from ${publications} where ${and(
    eq(publications.revisionId, revisions.id),
    eq(publications.siteId, revisions.siteId),
    eq(publications.action, 'publish'),
  )})`,
}

type Row = {
  id: string
  entryId: string
  createdAt: string
  actorKind: string
  actorUserId: string
  actorMeta: string | null
  frontmatter: string
  wordCount: number
  verdict: string
  published: number
}

function toHistory(row: Row): HistoryRevision {
  const verdict: Verdict = JSON.parse(row.verdict)
  const meta: Readonly<Record<string, unknown>> | null =
    row.actorMeta === null ? null : JSON.parse(row.actorMeta)
  const frontmatter: Readonly<Record<string, unknown>> = JSON.parse(row.frontmatter)
  return {
    id: row.id,
    entryId: row.entryId,
    createdAt: row.createdAt,
    actorKind:
      row.actorKind === 'token' || row.actorKind === 'oauth_client' ? row.actorKind : 'user',
    actorUserId: row.actorUserId,
    actorMeta: meta,
    authorName: null,
    frontmatter,
    wordCount: row.wordCount,
    verdict,
    published: row.published === 1,
  }
}

export async function listRevisions(
  db: Db,
  site: string,
  entryId: string,
  limit: number,
  cursor: { readonly createdAt: string; readonly id: string } | null,
): Promise<readonly HistoryRevision[]> {
  const rows = await db
    .select(COLUMNS)
    .from(revisions)
    .where(
      and(
        eq(revisions.siteId, site),
        eq(revisions.entryId, entryId),
        isNull(revisions.changesetId),
        cursor === null
          ? undefined
          : or(
              lt(revisions.createdAt, cursor.createdAt),
              and(eq(revisions.createdAt, cursor.createdAt), lt(revisions.id, cursor.id)),
            ),
      ),
    )
    .orderBy(desc(revisions.createdAt), desc(revisions.id))
    .limit(limit)
  return rows.map(toHistory)
}

export async function findRevision(
  db: Db,
  site: string,
  id: string,
): Promise<(HistoryRevision & { readonly markdown: string }) | null> {
  const [row] = await db
    .select({ ...COLUMNS, markdown: revisions.markdown })
    .from(revisions)
    .where(and(eq(revisions.siteId, site), eq(revisions.id, id), isNull(revisions.changesetId)))
    .limit(1)
  return row === undefined ? null : { ...toHistory(row), markdown: row.markdown }
}

export async function unitsOf(
  db: Db,
  site: string,
  revisionId: string,
): Promise<RevisionUnits | null> {
  const [revision] = await db
    .select({ schemaVersion: revisions.schemaVersion, fieldHashes: revisions.fieldHashes })
    .from(revisions)
    .where(and(eq(revisions.siteId, site), eq(revisions.id, revisionId)))
    .limit(1)
  if (revision === undefined || revision.schemaVersion === null || revision.fieldHashes === null) {
    return null
  }
  const sections = await db
    .select({
      id: revisionSections.sectionId,
      heading: revisionSections.heading,
      level: revisionSections.level,
      hash: revisionSections.hash,
      mdStart: revisionSections.mdStart,
      mdEnd: revisionSections.mdEnd,
      nodeStart: revisionSections.nodeStart,
      nodeEnd: revisionSections.nodeEnd,
    })
    .from(revisionSections)
    .where(and(eq(revisionSections.siteId, site), eq(revisionSections.revisionId, revisionId)))
    .orderBy(revisionSections.position)
  return {
    schemaVersion: revision.schemaVersion,
    fieldHashes: JSON.parse(revision.fieldHashes),
    sections,
  }
}
