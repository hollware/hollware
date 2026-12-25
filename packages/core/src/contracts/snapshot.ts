import type { DescribedSchema, ResolvedCollection } from '../config/types.ts'
import type { JsonObject } from './text.ts'

export interface SchemaSnapshot {
  readonly frontmatter: JsonObject | null
  readonly components: ReadonlyMap<string, JsonObject | null>
}

const SNAPSHOTS = new WeakMap<ResolvedCollection, SchemaSnapshot>()

function toJsonSchema(schema: DescribedSchema): JsonObject | null {
  try {
    return schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
  } catch {
    return null
  }
}

export function schemaSnapshot(collection: ResolvedCollection): SchemaSnapshot {
  let snapshot = SNAPSHOTS.get(collection)
  if (snapshot === undefined) {
    snapshot = {
      frontmatter: toJsonSchema(collection.schema),
      components: new Map(
        [...collection.components].map(([name, component]) => [
          name,
          toJsonSchema(component.props),
        ]),
      ),
    }
    SNAPSHOTS.set(collection, snapshot)
  }
  return snapshot
}
