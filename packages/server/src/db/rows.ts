import type { AcknowledgedWarning, EntryDocument, Verdict } from '@hollware/core'
import { and, eq, sql, type SQL } from 'drizzle-orm'

import type {
  Actor,
  RevisionSummary,
  StoredEntry,
  StoredPublication,
  StoredRevision,
} from '../ports.ts'
import { entries, publications, revisions, revisionTags } from './site-schema.ts'

export const entryFields = {
  id: entries.id,
  collection: entries.collection,
  locale: entries.locale,
  slug: entries.slug,
  parentId: entries.parentId,
  position: entries.position,
  slugPath: entries.slugPath,
  translationGroup: entries.translationGroup,
  publishedTranslationGroup: entries.publishedTranslationGroup,
  status: entries.status,
  version: entries.version,
  headRev: entries.headRev,
  publishedRev: entries.publishedRev,
  publishedAt: entries.publishedAt,
  scheduledAt: entries.scheduledAt,
  deletedAt: entries.deletedAt,
  updatedAt: entries.updatedAt,
}

export const revisionFields = {
  id: revisions.id,
  entryId: revisions.entryId,
  markdown: revisions.markdown,
  frontmatter: revisions.frontmatter,
  document: revisions.document,
  comarkVersion: revisions.comarkVersion,
  pipelineVersion: revisions.pipelineVersion,
  wordCount: revisions.wordCount,
  codeWords: revisions.codeWords,
  verdict: revisions.verdict,
  actorKind: revisions.actorKind,
  actorUserId: revisions.actorUserId,
  actorTokenId: revisions.actorTokenId,
  actorMeta: revisions.actorMeta,
  translationGroup: revisions.translationGroup,
  sourceLocale: revisions.sourceLocale,
  sourceRevisionId: revisions.sourceRevisionId,
  createdAt: revisions.createdAt,
}

export const revisionSummaryFields = {
  id: revisions.id,
  frontmatter: revisions.frontmatter,
  wordCount: revisions.wordCount,
  codeWords: revisions.codeWords,
  createdAt: revisions.createdAt,
}

export const publicationFields = {
  id: publications.id,
  entryId: publications.entryId,
  action: publications.action,
  revisionId: publications.revisionId,
  verdict: publications.verdict,
  acknowledged: publications.acknowledged,
  actorKind: publications.actorKind,
  actorUserId: publications.actorUserId,
  actorTokenId: publications.actorTokenId,
  actorMeta: publications.actorMeta,
  createdAt: publications.createdAt,
}

export function tagsOf(revision: typeof revisions): SQL<string> {
  return sql<string>`(select json_group_array(${revisionTags.tag}) from ${revisionTags} where ${and(
    eq(revisionTags.revisionId, revision.id),
    eq(revisionTags.siteId, revision.siteId),
  )})`
}

type EntryRow = { [Field in keyof typeof entryFields]: (typeof entries.$inferSelect)[Field] }
type RevisionRow = {
  [Field in keyof typeof revisionFields]: (typeof revisions.$inferSelect)[Field]
}
type RevisionSummaryRow = {
  [Field in keyof typeof revisionSummaryFields]: (typeof revisions.$inferSelect)[Field]
}
type PublicationRow = {
  [Field in keyof typeof publicationFields]: (typeof publications.$inferSelect)[Field]
}

function oneOf<const Candidates extends readonly string[]>(
  candidates: Candidates,
  value: string,
  what: string,
): Candidates[number] {
  for (const candidate of candidates) if (candidate === value) return candidate
  throw new Error(`A row has ${what} ${JSON.stringify(value)}, which the schema does not allow`)
}

export function entryStatus(value: string): StoredEntry['status'] {
  return oneOf(['draft', 'scheduled', 'published'], value, 'the status')
}

export function parentSlugOf(slugPath: string): string | null {
  const slugs = slugPath.split('/')
  return slugs.length < 2 ? null : (slugs[slugs.length - 2] ?? null)
}

export function toEntry(row: EntryRow): StoredEntry {
  return {
    id: row.id,
    collection: row.collection,
    locale: row.locale,
    slug: row.slug,
    parentId: row.parentId,
    parent: parentSlugOf(row.slugPath),
    position: row.position,
    slugPath: row.slugPath,
    translationGroup: row.translationGroup,
    publishedGroup: row.publishedTranslationGroup,
    status: entryStatus(row.status),
    version: row.version,
    headRevision: row.headRev,
    publishedRevision: row.publishedRev,
    publishedAt: row.publishedAt,
    scheduledAt: row.scheduledAt,
    deletedAt: row.deletedAt,
    updatedAt: row.updatedAt,
  }
}

function toActor(row: {
  actorKind: string
  actorUserId: string
  actorTokenId: string | null
  actorMeta: string | null
}): Actor {
  const meta: Readonly<Record<string, unknown>> | null =
    row.actorMeta === null ? null : JSON.parse(row.actorMeta)
  return {
    kind: oneOf(['token', 'user', 'oauth_client'], row.actorKind, 'the actor kind'),
    userId: row.actorUserId,
    tokenId: row.actorTokenId,
    meta,
  }
}

function parseTags(tagsJson: string): string[] {
  const tags: string[] = JSON.parse(tagsJson)
  return tags.toSorted()
}

export function toRevision(row: RevisionRow, tagsJson: string): StoredRevision {
  const frontmatter: Readonly<Record<string, unknown>> = JSON.parse(row.frontmatter)
  const document: EntryDocument = JSON.parse(row.document)
  const verdict: Verdict = JSON.parse(row.verdict)
  return {
    id: row.id,
    entryId: row.entryId,
    markdown: row.markdown,
    frontmatter,
    document,
    comarkVersion: row.comarkVersion,
    pipelineVersion: row.pipelineVersion,
    wordCount: row.wordCount,
    codeWords: row.codeWords,
    verdict,
    tags: parseTags(tagsJson),
    actor: toActor(row),
    translationGroup: row.translationGroup,
    translatedFrom:
      row.sourceLocale === null
        ? null
        : { locale: row.sourceLocale, revisionId: row.sourceRevisionId },
    createdAt: row.createdAt,
  }
}

export function toRevisionSummary(row: RevisionSummaryRow, tagsJson: string): RevisionSummary {
  const frontmatter: Readonly<Record<string, unknown>> = JSON.parse(row.frontmatter)
  return {
    id: row.id,
    frontmatter,
    tags: parseTags(tagsJson),
    wordCount: row.wordCount,
    codeWords: row.codeWords,
    createdAt: row.createdAt,
  }
}

export function toPublication(row: PublicationRow): StoredPublication {
  const verdict: Verdict | null = row.verdict === null ? null : JSON.parse(row.verdict)
  const acknowledged: AcknowledgedWarning[] = JSON.parse(row.acknowledged)
  return {
    id: row.id,
    entryId: row.entryId,
    action: oneOf(['publish', 'unpublish'], row.action, 'the action'),
    revisionId: row.revisionId,
    verdict,
    acknowledged,
    actor: toActor(row),
    createdAt: row.createdAt,
  }
}
