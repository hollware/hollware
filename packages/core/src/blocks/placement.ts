import type { ComponentDefinition } from '../config/types.ts'
import type { ContractFinding } from '../contracts/types.ts'
import type { ProcessedMarkdown } from '../markdown/types.ts'
import { blockInstances, type BlockInstance } from './instances.ts'
import { BLOCK_LIMITS } from './stored.ts'

type Components = ReadonlyMap<string, ComponentDefinition>

function finding(
  code: string,
  instance: BlockInstance | undefined,
  params: Readonly<Record<string, string | number>>,
  message: string,
  fix: string,
): ContractFinding {
  return {
    code: `block.${code}`,
    params,
    path: '/body',
    message,
    fix,
    ...(instance?.line === null || instance === undefined ? {} : { line: instance.line }),
  }
}

function name(text: string): string {
  return JSON.stringify(text)
}

function slotFindings(
  components: Components,
  instances: readonly BlockInstance[],
  index: number,
): ContractFinding[] {
  const instance = instances[index] as BlockInstance
  const slots = components.get(instance.name)?.block?.slots ?? {}
  const findings: ContractFinding[] = []
  for (const slot of instance.markdown) {
    if (slots[slot]?.markdown === true) continue
    findings.push(
      finding(
        'markdown',
        instance,
        { block: instance.name, slot },
        slots[slot] === undefined
          ? `The block ${name(instance.name)} has no slot ${name(slot)}, which holds Markdown here.`
          : `The slot ${name(slot)} of the block ${name(instance.name)} holds blocks only, and Markdown here.`,
        'Move the Markdown out of the block, or into a slot that takes it.',
      ),
    )
  }
  const children = instances.filter((child) => child.parent === index)
  for (const child of children) {
    const slot = child.slot ?? 'default'
    const allowed = slots[slot]?.blocks
    if (allowed === '*' || allowed?.includes(child.name) === true) continue
    findings.push(
      finding(
        'child',
        child,
        { block: instance.name, slot, child: child.name },
        allowed === undefined
          ? `The block ${name(instance.name)} has no slot ${name(slot)}, which holds the block ${name(child.name)} here.`
          : `The slot ${name(slot)} of the block ${name(instance.name)} takes no block ${name(child.name)}.`,
        allowed === undefined || allowed.length === 0
          ? 'Move the block out of there.'
          : `Put there only ${allowed.map(name).join(', ')}.`,
      ),
    )
  }
  for (const [slot, rule] of Object.entries(slots)) {
    const count = children.filter((child) => (child.slot ?? 'default') === slot).length
    if (rule.min !== undefined && count < rule.min) {
      findings.push(
        finding(
          'count',
          instance,
          { block: instance.name, slot, count, min: rule.min },
          `The slot ${name(slot)} of the block ${name(instance.name)} holds ${count} blocks, fewer than ${rule.min}.`,
          `Give it at least ${rule.min}.`,
        ),
      )
    }
    if (rule.max !== undefined && count > rule.max) {
      findings.push(
        finding(
          'count',
          instance,
          { block: instance.name, slot, count, max: rule.max },
          `The slot ${name(slot)} of the block ${name(instance.name)} holds ${count} blocks, more than ${rule.max}.`,
          `Keep at most ${rule.max}.`,
        ),
      )
    }
  }
  return findings
}

/** What is wrong with where the blocks of a body stand: the body, the slots and the counts. */
export function placementFindings(
  components: Components,
  markdown: ProcessedMarkdown,
): ContractFinding[] {
  const instances = blockInstances(
    markdown.document.nodes,
    markdown.extracted.components,
    (one) => components.get(one)?.block !== undefined,
  )
  if (instances.length > BLOCK_LIMITS.instances) {
    return [
      finding(
        'limit',
        instances[BLOCK_LIMITS.instances],
        { count: instances.length, max: BLOCK_LIMITS.instances },
        `The body holds ${instances.length} blocks, more than ${BLOCK_LIMITS.instances}.`,
        'Split the entry, or keep fewer blocks.',
      ),
    ]
  }
  return instances.flatMap((instance, index) => {
    const top =
      instance.parent === null && components.get(instance.name)?.block?.topLevel === false
        ? [
            finding(
              'top-level',
              instance,
              { block: instance.name },
              `The block ${name(instance.name)} stands in the body, where it may not.`,
              'Put it in the slot of a block that takes it.',
            ),
          ]
        : []
    return [...top, ...slotFindings(components, instances, index)]
  })
}
