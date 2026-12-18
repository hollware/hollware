import { canonicalJson, HollwareError, newId, type SiteDefinitionData } from '@hollware/core'
import type { DefinitionChange } from '../ports.ts'
import { assessCandidate, unmendedProblems } from './candidate.ts'
import { internalError } from './errors.ts'
import { applied, recordPending } from './promotion.ts'
import { change, currentOf, structureOf, versionNumber } from './structure.ts'
import type { OperationContext, OperationHandler } from './types.ts'

type Family = SiteDefinitionData['contentVersions'][string]
type Edition = Family['versions'][string]

interface Current {
  readonly version: number
  readonly definition: SiteDefinitionData
}

export function familyOf(current: Current, name: string): Family {
  const family = current.definition.contentVersions[name]
  if (family !== undefined) return family
  if (current.definition.collections[name] === undefined) {
    throw new HollwareError(
      'unknown_collection',
      `The site has no collection ${JSON.stringify(name)}.`,
      'Name a collection with versions, as describe_site lists it.',
    )
  }
  throw new HollwareError(
    'invalid_input',
    `The collection ${JSON.stringify(name)} has no versions.`,
    'Give it versions with enable_content_versions first.',
  )
}

function keysOf(family: Family): string {
  return Object.values(family.versions)
    .map((edition) => JSON.stringify(edition.key))
    .join(', ')
}

export function versionNamed(
  family: Family,
  collection: string,
  key: string,
): { readonly name: string; readonly edition: Edition } {
  for (const [name, edition] of Object.entries(family.versions)) {
    if (edition.key === key) return { name, edition }
  }
  if (Object.hasOwn(family.aliases, key)) {
    throw new HollwareError(
      'invalid_input',
      `${JSON.stringify(key)} is an alias of a version, and only a key names the version to change.`,
      `Pass the key of a version: ${keysOf(family)}.`,
    )
  }
  throw new HollwareError(
    'unknown_content_version',
    `The collection ${JSON.stringify(collection)} has no version ${JSON.stringify(key)}.`,
    `Pass one of its versions: ${keysOf(family)}.`,
  )
}

function withFamily(current: Current, name: string, family: Family): SiteDefinitionData {
  return {
    ...current.definition,
    contentVersions: { ...current.definition.contentVersions, [name]: family },
  }
}

export function problem(context: OperationContext, path: string, message: string, fix: string) {
  return {
    outcome: 'invalid' as const,
    problems: [{ path: `sites.${context.site.key}.contentVersions.${path}`, message, fix }],
  }
}

export const IN_A_CHANGESET =
  'Record it in a ChangeSet with changeset, for a person to review, or ask someone with schema:admin.'

export function goesLive(context: OperationContext, seen: boolean, fix: string): void {
  const scopes: readonly string[] = context.principal.scopes
  if (seen && !scopes.includes('schema:admin')) {
    throw new HollwareError(
      'insufficient_scope',
      'Readers would see this change at once, which takes schema:admin: versions:manage prepares private versions.',
      fix,
    )
  }
}

export async function recorded(
  context: OperationContext,
  current: Current,
  changeset: string,
  changes: readonly DefinitionChange[],
) {
  const site = context.site.key
  if (changes.length === 0) return { outcome: 'unchanged' as const, version: current.version }
  const held = await context.store.changesetDefinition(site, changeset)
  const same = (one: DefinitionChange) => (other: DefinitionChange) =>
    canonicalJson(one.path) === canonicalJson(other.path)
  const pending = held.changes.filter((one) => !changes.some(same(one)))
  const problems = [
    ...unmendedProblems(
      site,
      applied(current.definition, held.changes),
      applied(current.definition, [...pending, ...changes]),
    ),
  ]
  if (problems.length > 0) return { outcome: 'invalid' as const, problems }
  if ((await recordPending(context, changeset, held, changes)) === 'conflict') {
    throw new HollwareError(
      'conflict',
      `The ChangeSet ${changeset} recorded another change at the same place while this one was made.`,
      'Read it with get_changeset, then make the change again.',
    )
  }
  return { outcome: 'recorded' as const, version: current.version }
}

export const createContentVersion: OperationHandler<'create_content_version'> = async (
  input,
  context,
) => {
  const current = await currentOf(context)
  const family = familyOf(current, input.collection)
  const keys = [
    ...Object.values(family.versions).map((one) => one.key),
    ...Object.keys(family.aliases),
  ]
  if (keys.includes(input.key)) {
    return problem(
      context,
      `${input.collection}.versions`,
      `has ${JSON.stringify(input.key)} already, as the key of a version or an alias`,
      'Give the new version a key of its own.',
    )
  }
  const source = versionNamed(
    family,
    input.collection,
    input.from ?? family.aliases['stable'] ?? '',
  )
  const collection = current.definition.collections[source.name]
  if (collection === undefined) {
    throw internalError(context, `The version ${source.name} has no collection in the definition.`)
  }
  const copies = input.mode !== 'empty'
  if (copies && source.edition.state !== 'ready') {
    return problem(
      context,
      `${input.collection}.versions`,
      `cannot copy ${JSON.stringify(source.edition.key)}, which is ${source.edition.state}`,
      'Copy a ready version, or create this one with mode empty.',
    )
  }
  const visibility = input.visibility ?? (copies ? source.edition.visibility : 'public')
  goesLive(
    context,
    visibility !== 'private' || input.mode === 'published',
    'Pass visibility private and mode empty or drafts, or ask someone with schema:admin.',
  )
  const number = await versionNumber(context, current.definition, input.collection, family.next)
  const name = `${input.collection}@${number}`
  const next = withFamily(current, input.collection, {
    ...family,
    next: number + 1,
    versions: {
      ...family.versions,
      [name]: {
        key: input.key,
        label: input.label ?? {},
        order:
          input.order ?? Math.max(...Object.values(family.versions).map((one) => one.order)) + 1,
        copiedFrom: copies ? source.edition.key : null,
        maintenance: 'prerelease',
        visibility,
        indexing: null,
        state: copies ? 'preparing' : 'ready',
      },
    },
  })
  const definition = { ...next, collections: { ...next.collections, [name]: collection } }
  if (input.mode === 'empty') return change(context, current.version, definition, false)
  const { receipt } = context
  if (receipt === undefined) {
    throw internalError(context, 'A copy of a content version ran with no receipt to settle.')
  }
  const job = {
    id: newId('cvj'),
    operation: receipt,
    source: source.name,
    target: name,
    mode: input.mode,
  }
  const { site: after } = assessCandidate(context.site.key, definition)
  if (after !== null && input.mode === 'published') {
    const { copyProblems } = await import('./route-owner.ts')
    const problems = await copyProblems(structureOf(context).store, after, source.name, name)
    if (problems.length > 0) return { outcome: 'invalid' as const, problems: [...problems] }
  }
  const answer = await change(context, current.version, definition, false, job)
  if (answer.outcome !== 'updated') return answer
  await context.structure?.wake?.(context.site.key)
  return { ...answer, outcome: 'preparing' as const }
}

export const updateContentVersion: OperationHandler<'update_content_version'> = async (
  input,
  context,
) => {
  const current = await currentOf(context)
  const family = familyOf(current, input.collection)
  const { name, edition } = versionNamed(family, input.collection, input.contentVersion)
  const {
    idempotencyKey: _key,
    collection: _family,
    contentVersion: _version,
    changeset,
    ...given
  } = input
  if (
    edition.state === 'deleted' &&
    (given.visibility ?? edition.visibility) !== edition.visibility
  ) {
    return problem(
      context,
      `${input.collection}.versions.${name}.visibility`,
      'is that of a deleted version, whose old paths stay as readers knew them',
      'Leave visibility out. When a ChangeSet deleted the version, rollback_release brings it back.',
    )
  }
  if (changeset !== undefined) {
    return recorded(
      context,
      current,
      changeset,
      Object.entries(given).map(([field, value]) => ({
        path: ['contentVersions', input.collection, 'versions', name, field],
        value: canonicalJson(value),
      })),
    )
  }
  goesLive(
    context,
    edition.visibility !== 'private' || (given.visibility ?? 'private') !== 'private',
    IN_A_CHANGESET,
  )
  return change(
    context,
    current.version,
    withFamily(current, input.collection, {
      ...family,
      versions: { ...family.versions, [name]: { ...edition, ...given } },
    }),
    false,
  )
}

export const setContentVersionAlias: OperationHandler<'set_content_version_alias'> = async (
  input,
  context,
) => {
  const current = await currentOf(context)
  const family = familyOf(current, input.collection)
  const at = `${input.collection}.aliases.${input.alias}`
  const { [input.alias]: _old, ...kept } = family.aliases
  let aliases = kept
  if (input.contentVersion === null && input.alias === 'stable') {
    return problem(
      context,
      at,
      'names the default version, so it cannot be removed',
      'Point stable at another ready version instead.',
    )
  }
  if (input.contentVersion !== null) {
    const { edition } = versionNamed(family, input.collection, input.contentVersion)
    if (edition.state !== 'ready') {
      return problem(
        context,
        at,
        `cannot name ${JSON.stringify(edition.key)}, which is ${edition.state}`,
        'Point it at a ready version.',
      )
    }
    aliases = { ...family.aliases, [input.alias]: edition.key }
  }
  if (input.changeset !== undefined) {
    return recorded(context, current, input.changeset, [
      {
        path: ['contentVersions', input.collection, 'aliases', input.alias],
        value: input.contentVersion === null ? null : canonicalJson(input.contentVersion),
      },
    ])
  }
  const seen = (key: string | null | undefined) =>
    Object.values(family.versions).some((one) => one.key === key && one.visibility !== 'private')
  goesLive(
    context,
    input.alias === 'stable' || seen(family.aliases[input.alias]) || seen(input.contentVersion),
    IN_A_CHANGESET,
  )
  const definition = withFamily(current, input.collection, { ...family, aliases })
  const { site: after } = assessCandidate(context.site.key, definition)
  if (after !== null && input.alias === 'stable') {
    const { stableReferrers } = await import('./referrers.ts')
    const lookup = context.store.lookup(context.site.key)
    const [lost] = (await stableReferrers(context, context.site, after, lookup)).filter(
      ({ verdict }) => !verdict.ok,
    )
    if (lost !== undefined) {
      return problem(
        context,
        at,
        `would leave ${lost.entry.collection}/${lost.entry.locale}/${lost.entry.slug} without a page it references, which ${JSON.stringify(input.contentVersion)} does not publish`,
        'Publish that page in the version first, or change the reference.',
      )
    }
  }
  return change(context, current.version, definition, false)
}
