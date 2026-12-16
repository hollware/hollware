import { newId } from '@hollware/core'
import type { AcknowledgedWarning, Verdict } from '@hollware/core'
import { and, eq, getTableColumns, sql, type SQL } from 'drizzle-orm'
import type { SQLiteTable } from 'drizzle-orm/sqlite-core'

import type { Actor, NewRevision, StoredBlock, StoredSection } from '../ports.ts'
import { chunk, rowsPerStatement } from './chunks.ts'
import { revisionBlocks } from './blocks-schema.ts'
import type { Db } from './d1.ts'
import {
  entries,
  publications,
  revisions,
  revisionSections,
  revisionTags,
  sites,
} from './site-schema.ts'

export type RevisionRow = typeof revisions.$inferSelect

export type PublicationRow = Omit<typeof publications.$inferSelect, 'operationId'> & {
  readonly operationId: SQL
}

export const currentOperation: SQL = sql`(select ${sites.operationId} from ${sites})`

export function actorColumns(actor: Actor) {
  return {
    actorKind: actor.kind,
    actorUserId: actor.userId,
    actorTokenId: actor.tokenId,
    actorMeta: actor.meta === null ? null : JSON.stringify(actor.meta),
  }
}

export function distinctTags(tags: readonly string[]): string[] {
  return [...new Set(tags)].toSorted()
}

export function revisionRow(input: {
  readonly id: string
  readonly site: string
  readonly entryId: string
  readonly now: string
  readonly revision: NewRevision
  readonly translationGroup: string | null
}): RevisionRow {
  const { revision } = input
  return {
    id: input.id,
    siteId: input.site,
    entryId: input.entryId,
    markdown: revision.markdown,
    frontmatter: JSON.stringify(revision.frontmatter),
    document: JSON.stringify(revision.document),
    comarkVersion: revision.comarkVersion,
    pipelineVersion: revision.pipelineVersion,
    wordCount: revision.wordCount,
    codeWords: revision.codeWords,
    verdict: JSON.stringify(revision.verdict),
    ...actorColumns(revision.actor),
    changesetId: null,
    translationGroup: input.translationGroup,
    schemaVersion: revision.schemaVersion,
    fieldHashes: JSON.stringify(revision.fieldHashes),
    sourceLocale: revision.translatedFrom?.locale ?? null,
    sourceRevisionId: revision.translatedFrom?.revisionId ?? null,
    createdAt: input.now,
    updatedAt: input.now,
  }
}

export function publicationRow(input: {
  readonly site: string
  readonly entryId: string
  readonly now: string
  readonly actor: Actor
  readonly publish: {
    readonly revisionId: string
    readonly verdict: Verdict
    readonly acknowledged: readonly AcknowledgedWarning[]
  } | null
}): PublicationRow {
  return {
    id: newId('pub'),
    siteId: input.site,
    entryId: input.entryId,
    action: input.publish === null ? 'unpublish' : 'publish',
    revisionId: input.publish?.revisionId ?? null,
    verdict: input.publish === null ? null : JSON.stringify(input.publish.verdict),
    acknowledged: JSON.stringify(input.publish?.acknowledged ?? []),
    ...actorColumns(input.actor),
    createdAt: input.now,
    updatedAt: input.now,
    operationId: currentOperation,
  }
}

export function valuesOf(table: SQLiteTable, row: Readonly<Record<string, unknown>>): SQL {
  const values = Object.keys(getTableColumns(table)).map((field) => {
    const value = row[field]
    if (value === undefined) throw new Error(`The row has no value for the column ${field}`)
    return sql`${value}`
  })
  return sql.join(values, sql`, `)
}

export function insertRevisionAtVersion(db: Db, row: RevisionRow, version: number) {
  return db
    .insert(revisions)
    .select(
      sql`select ${valuesOf(revisions, row)} from ${entries} where ${and(
        eq(entries.id, row.entryId),
        eq(entries.siteId, row.siteId),
        eq(entries.version, version),
      )}`,
    )
}

export function insertTags(
  db: Db,
  input: { site: string; revisionId: string; tags: readonly string[]; now: string },
) {
  const perStatement = rowsPerStatement(6, 2)
  return chunk(input.tags, perStatement).map((tags) => {
    const rows = tags.map((tag) => sql`(${newId('tag')}, ${tag})`)
    return db
      .insert(revisionTags)
      .select(
        sql`with "t" ("id", "tag") as (values ${sql.join(rows, sql`, `)}) select "t"."id", ${input.site}, ${input.revisionId}, "t"."tag", ${input.now}, ${input.now} from "t" where exists (select 1 from ${revisions} where ${and(
          eq(revisions.id, input.revisionId),
          eq(revisions.siteId, input.site),
        )})`,
      )
  })
}

export function insertSections(
  db: Db,
  input: {
    site: string
    revisionId: string
    sections: readonly StoredSection[]
    now: string
  },
) {
  const perStatement = rowsPerStatement(6, 10)
  return chunk(
    input.sections.map((section, position) => ({ section, position })),
    perStatement,
  ).map((rows) => {
    const values = rows.map(
      ({ section, position }) =>
        sql`(${newId('rsc')}, ${position}, ${section.id}, ${section.heading}, ${section.level}, ${section.hash}, ${section.mdStart}, ${section.mdEnd}, ${section.nodeStart}, ${section.nodeEnd})`,
    )
    return db
      .insert(revisionSections)
      .select(
        sql`with "s" ("id", "position", "section_id", "heading", "level", "hash", "md_start", "md_end", "node_start", "node_end") as (values ${sql.join(values, sql`, `)}) select "s"."id", ${input.site}, ${input.revisionId}, "s"."position", "s"."section_id", "s"."heading", "s"."level", "s"."hash", "s"."md_start", "s"."md_end", "s"."node_start", "s"."node_end", ${input.now}, ${input.now} from "s" where exists (select 1 from ${revisions} where ${and(
          eq(revisions.id, input.revisionId),
          eq(revisions.siteId, input.site),
        )})`,
      )
  })
}

export function insertBlocks(
  db: Db,
  input: {
    site: string
    revisionId: string
    blocks: readonly StoredBlock[] | undefined
    now: string
  },
) {
  const perStatement = rowsPerStatement(6, 9)
  return chunk(
    (input.blocks ?? []).map((block, position) => ({ block, position })),
    perStatement,
  ).map((rows) => {
    const values = rows.map(
      ({ block, position }) =>
        sql`(${newId('rbk')}, ${position}, ${block.id}, ${block.name}, ${block.parent}, ${block.slot}, ${block.hash}, ${block.line}, ${JSON.stringify(block.path)})`,
    )
    return db
      .insert(revisionBlocks)
      .select(
        sql`with "b" ("id", "position", "block_id", "name", "parent_block_id", "slot", "hash", "line", "path") as (values ${sql.join(values, sql`, `)}) select "b"."id", ${input.site}, ${input.revisionId}, "b"."position", "b"."block_id", "b"."name", "b"."parent_block_id", "b"."slot", "b"."hash", "b"."line", "b"."path", ${input.now}, ${input.now} from "b" where exists (select 1 from ${revisions} where ${and(
          eq(revisions.id, input.revisionId),
          eq(revisions.siteId, input.site),
        )}) order by "b"."position"`,
      )
  })
}

export function insertPublishAtVersion(db: Db, row: PublicationRow, version: number) {
  return db
    .insert(publications)
    .select(
      sql`select ${valuesOf(publications, { ...row, revisionId: entries.headRev })} from ${entries} where ${and(
        eq(entries.id, row.entryId),
        eq(entries.siteId, row.siteId),
        eq(entries.version, version),
      )}`,
    )
}

export function insertUnpublishIfPublished(db: Db, row: PublicationRow) {
  return db
    .insert(publications)
    .select(
      sql`select ${valuesOf(publications, row)} from ${entries} where ${and(
        eq(entries.id, row.entryId),
        eq(entries.siteId, row.siteId),
        eq(entries.status, 'published'),
      )}`,
    )
}
