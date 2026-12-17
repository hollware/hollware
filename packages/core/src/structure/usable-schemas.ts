import { Validator } from '@cfworker/json-schema'
import type { ConfigProblem } from '../config/config-error.ts'
import type { DescribedSchema, ResolvedSite } from '../config/types.ts'

/** The schemas of a site that no value can be checked against, such as one that repeats an `$id`. */
export function unusableSchemas(site: ResolvedSite): ConfigProblem[] {
  const problems: ConfigProblem[] = []
  const judge = (path: string, schema: DescribedSchema) => {
    try {
      new Validator(schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' }))
    } catch (error) {
      problems.push({
        path: `sites.${site.key}.collections.${path}`,
        message: `is no usable JSON Schema: ${String(error)}`,
        fix: 'Give no two subschemas one "$id".',
      })
    }
  }
  for (const { name, schema, components } of site.collections.values()) {
    judge(`${name}.schema`, schema)
    for (const [one, { props }] of components) judge(`${name}.components.${one}.props`, props)
  }
  return problems
}
