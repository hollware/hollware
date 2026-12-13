import { schemas } from '@hollware/core'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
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
  entries: z.record(z.string(), exported),
})

export type Exported = z.output<typeof exported>

export type Manifest = z.output<typeof manifest>

export function sha256(text: string): string {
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
