import type { ResolvedCollection } from '../config/types.ts'
import { explained, type FixSubject } from './schema-fix.ts'
import { schemaSnapshot } from './snapshot.ts'
import { type JsonObject, pointer } from './text.ts'
import type { ContractFinding } from './types.ts'

const FRONTMATTER: FixSubject = { container: 'the frontmatter', noun: 'field' }

export type FrontmatterCheck =
  | { readonly passed: true; readonly value: unknown }
  | { readonly passed: false; readonly findings: readonly ContractFinding[] }

export async function checkFrontmatter(
  collection: ResolvedCollection,
  frontmatter: JsonObject,
): Promise<FrontmatterCheck> {
  const result = await collection.schema['~standard'].validate(frontmatter)
  if (!result.issues) return { passed: true, value: result.value }
  const json = schemaSnapshot(collection).frontmatter
  return {
    passed: false,
    findings: result.issues.map((issue) => {
      const { segments, kind, params, fix } = explained(issue, {
        subject: FRONTMATTER,
        schema: json,
        input: frontmatter,
      })
      return {
        path: `/frontmatter${pointer(segments)}`,
        message: issue.message,
        code: `schema.${kind}`,
        params,
        fix,
      }
    }),
  }
}
