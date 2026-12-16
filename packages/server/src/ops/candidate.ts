import {
  canonicalJson,
  compileSites,
  ConfigError,
  HollwareError,
  layoutProblems,
  storedLayout,
  storedMenu,
  storedBlockType,
  storedRecipe,
  type ResolvedSite,
} from '@hollware/core'
import type { ChangesetDefinition, HeldDefinition } from '../ports.ts'
import { applied, isStale } from './promotion.ts'
import type { OperationContext } from './types.ts'

export interface Problem {
  readonly path: string
  readonly message: string
  readonly fix: string
}

export const GOVERNED = {
  menus: { schema: storedMenu, operation: 'set_menu' },
  recipes: { schema: storedRecipe, operation: 'set_recipe' },
  layouts: { schema: storedLayout, operation: 'set_layout' },
  blocks: { schema: storedBlockType, operation: 'set_block_type' },
} as const

export type GovernedRoot = keyof typeof GOVERNED

export const GOVERNED_ROOTS = Object.keys(GOVERNED) as GovernedRoot[]

export function isGovernedPath(path: readonly string[]): boolean {
  const [root, name, ...rest] = path
  return GOVERNED_ROOTS.some((one) => one === root) && name !== undefined && rest.length === 0
}

export function staleGoverned(held: HeldDefinition): boolean {
  return held.changes.some((change) => isGovernedPath(change.path) && isStale(held, change))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function governedProblems(key: string, definition: unknown): Problem[] {
  if (!isRecord(definition)) return []
  return GOVERNED_ROOTS.flatMap((root) => {
    const held = definition[root]
    if (!isRecord(held)) return []
    return Object.entries(held).flatMap(([name, value]) => {
      const parsed = GOVERNED[root].schema.safeParse(value)
      if (parsed.success) return []
      return parsed.error.issues.map((issue) => ({
        path: `sites.${key}.${root}.${name}${issue.path.map((part) => (typeof part === 'number' ? `[${part}]` : `.${String(part)}`)).join('')}`,
        message: issue.message,
        fix: `Change it with ${GOVERNED[root].operation} in a ChangeSet, as the message says.`,
      }))
    })
  })
}

export function compileCandidate(
  key: string,
  definition: unknown,
): { readonly site: ResolvedSite } | { readonly problems: readonly Problem[] } {
  let site: ResolvedSite | undefined
  try {
    site = compileSites({ [key]: definition }).sites.get(key)
  } catch (error) {
    if (error instanceof ConfigError) return { problems: error.problems.map((one) => ({ ...one })) }
    throw error
  }
  const problems = governedProblems(key, definition)
  if (problems.length > 0) return { problems }
  if (site === undefined) throw new Error(`The site ${key} compiled to no site`)
  const layouts = layoutProblems(site)
  if (layouts.length > 0) return { problems: layouts }
  return { site }
}

export function unmendedProblems(key: string, before: unknown, after: unknown): readonly Problem[] {
  const problemsIn = (definition: unknown) => {
    const made = compileCandidate(key, definition)
    return 'problems' in made ? made.problems : []
  }
  const found = problemsIn(after)
  if (found.length === 0) return []
  const held = problemsIn(before)
  const had = new Set(held.map((one) => `${one.path} ${one.message}`))
  const added = found.filter((one) => !had.has(`${one.path} ${one.message}`))
  if (added.length > 0) return added
  return found.length < held.length ? [] : found
}

export function invalidCandidate(what: string, problems: readonly Problem[]): HollwareError {
  const listed = problems.map((one) => `${one.path} ${one.message}`).join('; ')
  return new HollwareError(
    'conflict',
    `${what} would leave a site whose definition does not hold: ${listed}.`,
    problems[0]?.fix ?? 'Read the definition with get_structure, and change what it names.',
  )
}

export function candidateOf(key: string, changeset: string, held: ChangesetDefinition) {
  const live: unknown = held.definition === null ? null : JSON.parse(held.definition)
  const made = compileCandidate(key, applied(live, held.changes))
  if ('problems' in made) throw invalidCandidate(`The ChangeSet ${changeset}`, made.problems)
  return made.site
}

export async function candidateSite(
  context: Pick<OperationContext, 'site' | 'store'>,
  changeset: string,
): Promise<ResolvedSite> {
  const held = await context.store.changesetDefinition(context.site.key, changeset)
  if (held.changes.length === 0) return context.site
  return candidateOf(context.site.key, changeset, held)
}

export async function inCandidate<Context extends Pick<OperationContext, 'site' | 'store'>>(
  context: Context,
  changeset: string,
): Promise<Context> {
  const site = await candidateSite(context, changeset)
  return site === context.site ? context : { ...context, site }
}

const BY_ID = new Set([
  'get_changeset',
  'preview_changeset',
  'activate_changeset',
  'rebase_changeset',
  'resolve_item',
])

const DEFINES = new Set([
  'set_menu',
  'delete_menu',
  'set_recipe',
  'delete_recipe',
  'set_layout',
  'set_block_type',
  'delete_block_type',
  'update_content_version',
  'set_content_version_alias',
  'delete_content_version',
])

export function changesetOf(name: string, input: unknown): string | null {
  if (DEFINES.has(name)) return null
  const value = Reflect.get(Object(input), BY_ID.has(name) ? 'id' : 'changeset')
  return typeof value === 'string' ? value : null
}

export function governedKept(
  key: string,
  current: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
): { readonly next: Record<string, unknown> } | { readonly problems: readonly Problem[] } {
  const problems: Problem[] = []
  const kept: Record<string, unknown> = { ...next }
  for (const root of GOVERNED_ROOTS) {
    const given = next[root]
    const held = current[root]
    if (given === undefined) {
      if (held !== undefined) kept[root] = held
      continue
    }
    if (canonicalJson(given) !== canonicalJson(held ?? {})) {
      problems.push({
        path: `sites.${key}.${root}`,
        message: `differs from the ${root} of the site`,
        fix: `Leave ${root} out, and change ${root} with ${GOVERNED[root].operation} in a ChangeSet.`,
      })
    }
  }
  return problems.length > 0 ? { problems } : { next: kept }
}
