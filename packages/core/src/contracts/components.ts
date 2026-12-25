import { registerBuiltIn } from './registry.ts'
import { runtimeOf } from './runtime.ts'
import type { FixSubject } from './schema-fix.ts'
import { schemaSnapshot } from './snapshot.ts'
import { quote } from './text.ts'
import type { Contract, ContractFinding } from './types.ts'

export const COMPONENTS: Contract<unknown> = registerBuiltIn(
  {
    id: 'components',
    severity: 'error',
    description:
      'The props of every component in the body match the schema of that component, and every block stands where its type allows.',
    async check(context) {
      const { collection } = runtimeOf('components', context)
      const schemas = schemaSnapshot(collection).components
      const findings: ContractFinding[] = []
      for (const use of context.markdown.extracted.components) {
        const definition = collection.components.get(use.name)
        if (definition === undefined) continue
        const result = await definition.props['~standard'].validate(use.props)
        if (!result.issues) continue
        const { explained, label } = await import('./schema-fix.ts')
        const subject: FixSubject = { container: `the component ${quote(use.name)}`, noun: 'prop' }
        for (const issue of result.issues) {
          const { segments, kind, params, fix } = explained(issue, {
            subject,
            schema: schemas.get(use.name) ?? null,
            input: use.props,
          })
          const which = segments.length === 0 ? 'The props' : `The prop ${quote(label(segments))}`
          findings.push({
            code: `component.${kind}`,
            params: { ...params, component: use.name },
            path: '/body',
            message: `${which} of the component ${quote(use.name)} ${segments.length === 0 ? 'are' : 'is'} invalid: ${issue.message}`,
            fix,
            line: use.line,
          })
        }
      }
      let typed = false
      for (const component of collection.components.values())
        typed ||= component.block !== undefined
      if (typed) {
        const { placementFindings } = await import('../blocks/placement.ts')
        findings.push(...placementFindings(collection.components, context.markdown))
      }
      return findings
    },
  },
  { readsFrontmatter: false },
)
