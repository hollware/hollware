import {
  HollwareError,
  type Effect,
  type ResolvedEdition,
  type ResolvedSite,
  type SiteDescription,
} from '@hollware/core'
import { hidden, listed } from './collections.ts'
import type { OperationContext } from './types.ts'

type Reading = Pick<OperationContext, 'site' | 'reader' | 'view'>

const FAMILY_INPUT: ReadonlySet<string> = new Set([
  'compare_content_versions',
  'create_content_version',
  'delete_content_version',
  'enable_content_versions',
  'restore_content_version',
  'set_content_version_alias',
  'update_content_version',
])

const FAMILY_LEVEL: ReadonlySet<string> = new Set(['set_layout'])

const OPAQUE: ReadonlySet<string> = new Set([
  'frontmatter',
  'document',
  'fields',
  'schema',
  'definition',
  'params',
  'menu',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function editionOf(site: ResolvedSite, name: string | undefined): ResolvedEdition | null {
  return name === undefined ? null : (site.collections.get(name)?.edition ?? null)
}

function keysOf(context: Reading, family: string): string {
  return (context.site.families.get(family)?.versions ?? [])
    .map((name) => editionOf(context.site, name))
    .filter((edition) => edition !== null && listed(context, edition))
    .map((edition) => JSON.stringify(edition?.key))
    .join(', ')
}

function unknownVersion(context: Reading, family: string, key: string): HollwareError {
  return new HollwareError(
    'unknown_content_version',
    `The collection "${family}" has no version ${JSON.stringify(key)}.`,
    `Pass one of its versions: ${keysOf(context, family)}. describe_site lists them.`,
  )
}

export function toInternal(
  context: Reading,
  spec: { readonly name: string; readonly effect: Effect },
  input: unknown,
): unknown {
  if (FAMILY_INPUT.has(spec.name) || !isRecord(input)) return input
  const { collection, contentVersion, ...rest } = input
  if (typeof collection !== 'string') return input
  if (collection.includes('@')) {
    throw new HollwareError(
      'unknown_collection',
      `The site has no collection ${JSON.stringify(collection)}.`,
      `Name the collection "${collection.split('@')[0]}" and its version by contentVersion.`,
    )
  }
  if (FAMILY_LEVEL.has(spec.name)) return input
  const family = context.site.families.get(collection)
  const key = typeof contentVersion === 'string' ? contentVersion : undefined
  if (family === undefined) {
    if (key === undefined) return input
    throw new HollwareError(
      'unknown_content_version',
      `The collection "${collection}" has no versions.`,
      'Leave contentVersion out for it.',
    )
  }
  const writes = spec.effect !== 'read'
  if (key === undefined && writes) {
    throw new HollwareError(
      'invalid_input',
      `The collection "${collection}" has versions, and ${spec.name} writes to one of them.`,
      `Pass contentVersion, the key of a version: ${keysOf(context, collection)}.`,
    )
  }
  const alias = family.aliases.get(key ?? 'stable')
  if (alias !== undefined && writes) {
    throw new HollwareError(
      'invalid_input',
      `${JSON.stringify(key)} is an alias of a version, and aliases resolve only on reads.`,
      `Pass the key of a version: ${keysOf(context, collection)}.`,
    )
  }
  return { ...rest, collection: versionIn(context, collection, key) }
}

export function versionIn(context: Reading, collection: string, asked: string | undefined): string {
  const family = context.site.families.get(collection)
  const key = asked ?? 'stable'
  const name =
    family?.aliases.get(key) ??
    family?.versions.find((one) => editionOf(context.site, one)?.key === key)
  const edition = editionOf(context.site, name)
  const shown = asked === undefined ? listed(context, edition) : !hidden(edition)
  if (name === undefined || edition === null || !shown) {
    throw unknownVersion(context, collection, key)
  }
  return name
}

function walk(site: ResolvedSite, value: unknown, named = false): unknown {
  if (Array.isArray(value)) return value.map((item) => walk(site, item))
  if (!isRecord(value)) return value
  const answer: Record<string, unknown> = {}
  for (const [key, inner] of Object.entries(value)) {
    const opaque = key === 'contentVersions' ? isRecord(inner) : OPAQUE.has(key)
    answer[key] = opaque && !named ? inner : walk(site, inner, key === 'references')
  }
  const collection = value['collection']
  const edition = typeof collection === 'string' ? editionOf(site, collection) : null
  if (edition !== null) {
    answer['collection'] = edition.family
    if (typeof value['contentVersion'] !== 'string') answer['contentVersion'] = edition.key
  }
  return answer
}

export function searchScope(context: Reading, contentVersion: string | undefined): string[] {
  const site = context.site
  const scope = [...site.collections]
    .filter(([, collection]) => collection.edition === null)
    .map(([name]) => name)
  let named = contentVersion === undefined
  for (const family of site.families.values()) {
    const chosen =
      contentVersion === undefined
        ? undefined
        : (family.aliases.get(contentVersion) ??
          family.versions.find((name) => editionOf(site, name)?.key === contentVersion))
    const asked = editionOf(site, chosen)
    const known = asked !== null && !hidden(asked)
    if (known) named = true
    const name = known ? chosen : family.aliases.get('stable')
    const edition = editionOf(site, name)
    if (name !== undefined && edition?.visibility === 'public' && edition.state === 'ready') {
      scope.push(name)
    }
  }
  if (named) return scope
  throw new HollwareError(
    'unknown_content_version',
    `No collection of the site has a version ${JSON.stringify(contentVersion)}.`,
    'Leave contentVersion out, or pass a version that describe_site lists.',
  )
}

export function toPublic<Output>(site: ResolvedSite, output: Output): Output {
  if (site.families.size === 0) return output
  return walk(site, output) as Output
}

type Described = SiteDescription['collections'][number]

function contentVersionsOf(context: Reading, name: string) {
  const family = context.site.families.get(name)
  const versions = (family?.versions ?? []).flatMap((internal) => {
    const edition = editionOf(context.site, internal)
    if (edition === null) return []
    if (context.reader === true && !listed(context, edition)) return []
    const { key, label, order, copiedFrom, maintenance, visibility, indexing, state } = edition
    return [{ key, label, order, copiedFrom, maintenance, visibility, indexing, state }]
  })
  const keys = new Set(versions.map((version) => version.key))
  const aliases: Record<string, string> = {}
  for (const [alias, internal] of family?.aliases ?? []) {
    const key = editionOf(context.site, internal)?.key
    if (key !== undefined && keys.has(key)) aliases[alias] = key
  }
  return {
    urlStrategy: family?.urlStrategy ?? 'clean',
    versions: versions.map((version) =>
      version.copiedFrom !== null && !keys.has(version.copiedFrom)
        ? { ...version, copiedFrom: null }
        : version,
    ),
    aliases,
  }
}

function defaultFor(context: Reading, name: string): string | undefined {
  const family = context.site.families.get(name)
  const stable = family?.aliases.get('stable')
  return [stable, ...(family?.versions ?? []).toReversed()].find((one) => {
    const edition = editionOf(context.site, one)
    return edition !== null && listed(context, edition)
  })
}

export function describeVersions(
  context: Reading,
  described: SiteDescription,
  chosen: string | undefined,
): SiteDescription {
  const site = context.site
  const picked = editionOf(site, chosen)
  const collections: Described[] = []
  for (const one of described.collections) {
    const edition = editionOf(site, one.name)
    if (edition === null) {
      collections.push(one)
      continue
    }
    const shown = picked?.family === edition.family ? chosen : defaultFor(context, edition.family)
    if (shown !== one.name) continue
    collections.push({
      ...one,
      name: edition.family,
      contentVersions: contentVersionsOf(context, edition.family),
    })
  }
  const { layouts, ...rest } = described
  const names = new Set(collections.map(({ name }) => name))
  const kept = Object.entries(layouts ?? {}).filter(
    ([name]) => context.reader !== true || names.has(name),
  )
  return {
    ...rest,
    collections,
    ...(kept.length === 0 ? {} : { layouts: Object.fromEntries(kept) }),
  }
}

export function refuseVersionSlug(
  site: ResolvedSite,
  collection: { readonly edition: ResolvedEdition | null },
  slug: string,
): void {
  const family = site.families.get(collection.edition?.family ?? '')
  if (family === undefined) return
  const keys = family.versions.map((name) => site.collections.get(name)?.edition?.key)
  if (!family.aliases.has(slug) && !keys.includes(slug)) return
  throw new HollwareError(
    'invalid_input',
    `The slug ${JSON.stringify(slug)} names a version of the collection, so a page at the root cannot take it.`,
    'Give the entry another slug, or put it under a parent.',
  )
}
