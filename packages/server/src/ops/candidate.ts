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
  type ResolvedCollection,
  type ResolvedSite,
} from '@hollware/core'
import { Validator } from '@cfworker/json-schema'
import type { ChangesetDefinition, HeldDefinition } from '../ports.ts'
import { applied, isStale } from './promotion.ts'
import type { OperationContext } from './types.ts'

export interface Problem {
  readonly path: string
  readonly message: string
  readonly fix: string
  readonly identity?: readonly unknown[]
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

function redirectProblems(key: string, site: ResolvedSite, definition: unknown): Problem[] {
  return [...site.collections.values()].flatMap((collection) => {
    const edition = collection.edition
    if (edition?.state !== 'deleted') return []
    const raw: unknown = Reflect.get(
      Object(
        Reflect.get(Object(Reflect.get(Object(definition), 'contentVersions')), edition.family),
      ).versions,
      collection.name,
    )
    const redirectTo: unknown = Reflect.get(Object(raw), 'redirectTo')
    if (typeof redirectTo !== 'string' || redirectTo.startsWith('/')) return []
    const target = (site.families.get(edition.family)?.versions ?? [])
      .map((name) => site.collections.get(name)?.edition)
      .find((one) => one?.key === redirectTo)
    if (target?.state === 'ready' && target.visibility !== 'private') return []
    const what =
      target === undefined || target === null
        ? 'no version'
        : target.state === 'ready'
          ? 'private'
          : target.state
    return [
      {
        path: `sites.${key}.contentVersions.${edition.family}.versions.${collection.name}.redirectTo`,
        message: `sends the pages of ${JSON.stringify(edition.key)} to ${JSON.stringify(redirectTo)}, which is ${what}`,
        fix: 'Keep the version it names ready and seen by readers, or delete it too with delete_content_version, which sends these pages on.',
      },
    ]
  })
}

function unusableSchemas(key: string, site: ResolvedSite): Problem[] {
  const problems: Problem[] = []
  const judge = (path: string, schema: ResolvedCollection['schema']) => {
    try {
      new Validator(schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' }))
    } catch (error) {
      problems.push({
        path: `sites.${key}.collections.${path}`,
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

export interface Assessed {
  readonly site: ResolvedSite | null
  readonly problems: readonly Problem[]
}

export function assessCandidate(key: string, definition: unknown): Assessed {
  const problems: Problem[] = []
  let site: ResolvedSite | null = null
  try {
    site = compileSites({ [key]: definition }).sites.get(key) ?? null
    if (site === null) throw new Error(`The site ${key} compiled to no site`)
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error
    problems.push(...error.problems.map((one) => ({ ...one })))
  }
  problems.push(...governedProblems(key, definition))
  if (site !== null)
    problems.push(
      ...layoutProblems(site),
      ...unusableSchemas(key, site),
      ...redirectProblems(key, site, definition),
    )
  return { site, problems }
}

export function compileCandidate(
  key: string,
  definition: unknown,
): { readonly site: ResolvedSite } | { readonly problems: readonly Problem[] } {
  const { site, problems } = assessCandidate(key, definition)
  if (problems.length > 0 || site === null) return { problems: problems.map(shown) }
  return { site }
}

function shown({ path, message, fix }: Problem): Problem {
  return { path, message, fix }
}

function identityOf(problem: Problem): string {
  return JSON.stringify(problem.identity ?? [problem.path, problem.message])
}

export function addedProblems(
  before: readonly Problem[],
  after: readonly Problem[],
): readonly Problem[] {
  const held = new Map<string, number>()
  for (const one of before) held.set(identityOf(one), (held.get(identityOf(one)) ?? 0) + 1)
  return after.flatMap((one) => {
    const left = held.get(identityOf(one)) ?? 0
    if (left === 0) return [shown(one)]
    held.set(identityOf(one), left - 1)
    return []
  })
}

export function unmendedProblems(key: string, before: unknown, after: unknown): readonly Problem[] {
  const found = assessCandidate(key, after)
  if (found.problems.length === 0) return []
  return addedProblems(assessCandidate(key, before).problems, found.problems)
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
  const next = applied(live, held.changes)
  const made = assessCandidate(key, next)
  const added =
    made.problems.length === 0
      ? []
      : addedProblems(assessCandidate(key, live).problems, made.problems)
  if (added.length > 0) throw invalidCandidate(`The ChangeSet ${changeset}`, added)
  if (made.site === null) {
    throw invalidCandidate(`The ChangeSet ${changeset}`, made.problems.map(shown))
  }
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
