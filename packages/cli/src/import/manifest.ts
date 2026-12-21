import { schemas } from '@hollware/core'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as z from 'zod'
import { CliError } from '../errors.ts'
import { printable } from '../format.ts'

export const MANIFEST_FILE = '_export.json'

const exported = z.strictObject({
  id: schemas.entryId,
  version: schemas.version,
  revision: schemas.revisionId,
  schemaVersion: z.string().nullable(),
  sha256: schemas.unitHash,
  fieldHashes: z.record(z.string(), schemas.unitHash).nullable(),
  sections: z.array(z.strictObject(schemas.sectionUnit.omit({ anchor: true }).shape)).nullable(),
})

const manifest = z.strictObject({
  site: z.string().min(1),
  contentVersion: z
    .strictObject({ collection: z.string().min(1), key: z.string().min(1) })
    .optional(),
  entries: z.record(z.string(), exported),
})

export type Exported = z.output<typeof exported>

export type Manifest = z.output<typeof manifest>

type Entry = z.output<typeof schemas.entry>

export function sha256(text: string | Uint8Array): string {
  return createHash('sha256').update(text).digest('hex')
}

export function keyOf(tool: string, input: Readonly<Record<string, unknown>>): string {
  return `hollware-import:${sha256(JSON.stringify([tool, input]))}`
}

export function readManifest(root: string, directory: string): Manifest | undefined {
  const file = join(root, MANIFEST_FILE)
  if (!existsSync(file)) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw new CliError(
      `${printable(directory)}/${MANIFEST_FILE} is not JSON: put back the one the export wrote, or remove it to import the files as new Markdown. Nothing was sent.`,
    )
  }
  const checked = manifest.safeParse(parsed)
  if (!checked.success) {
    const issue = checked.error.issues[0]
    throw new CliError(
      `${printable(directory)}/${MANIFEST_FILE} is not as an export writes it (${printable(issue?.path.join('.') ?? '')}: ${printable(issue?.message ?? '')}): put back the one the export wrote, or remove it to import the files as new Markdown. Nothing was sent.`,
    )
  }
  return checked.data
}

export function recordOf(entry: Entry, markdown: string): Exported {
  return {
    id: entry.id,
    version: entry.version,
    revision: entry.revision,
    schemaVersion: entry.schemaVersion ?? null,
    sha256: sha256(markdown),
    fieldHashes: entry.fieldHashes ?? null,
    sections:
      entry.sections?.map(({ id, heading, level, hash }) => ({ id, heading, level, hash })) ?? null,
  }
}

export function writeManifest(root: string, directory: string, manifest: Manifest): void {
  const temporary = join(root, `.${MANIFEST_FILE}.tmp`)
  try {
    writeFileSync(temporary, `${JSON.stringify(manifest, null, 2)}\n`)
    renameSync(temporary, join(root, MANIFEST_FILE))
  } catch (error) {
    throw new CliError(
      `could not write ${printable(directory)}/${MANIFEST_FILE}: ${error instanceof Error ? error.message : String(error)}. The drafts above are written: export again into a new directory before you edit more.`,
    )
  }
}
