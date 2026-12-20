import {
  canonicalJson,
  HollwareError,
  type ResolvedEdition,
  type ResolvedSite,
  siteDefinitionData,
  type SiteDefinitionData,
} from '@hollware/core'
import type { DefinitionChange, EditionDeletion } from '../ports.ts'
import { actorOf, personInTheLoop } from './actor.ts'
import {
  familyOf,
  goesLive,
  IN_A_CHANGESET,
  problem,
  recorded,
  versionNamed,
} from './content-versions.ts'
import { internalError } from './errors.ts'
import { preparingHeld } from './preparing.ts'
import { applied, definitionWrite, mirrored, withRedirects } from './promotion.ts'
import { asReader } from './readers.ts'
import { restoredEntries } from './releases.ts'
import { resolvePath } from './resolve.ts'
import { conflict } from './structure.ts'
import type { OperationContext, OperationHandler } from './types.ts'

type Family = SiteDefinitionData['contentVersions'][string]

const SHOWN = 10

async function entryAt(
  context: OperationContext,
  site: ResolvedSite,
  path: string,
): Promise<{ readonly id: string; readonly collection: string } | null> {
  const found = await resolvePath({ path }, asReader({ ...context, site, view: 'published' }))
  if (found.outcome !== 'ok' && found.outcome !== 'redirect') return null
  const view = await context.store.findEntry(
    site.key,
    { collection: found.collection, locale: found.locale, slug: found.slug },
    'published',
  )
  return view === null ? null : { id: view.entry.id, collection: view.entry.collection }
}

export async function deletionTarget(
  context: OperationContext,
  site: ResolvedSite,
  from: string,
  redirectTo: string,
): Promise<EditionDeletion['to'] | null> {
  if (redirectTo.startsWith('/')) {
    const entry = await entryAt(context, site, redirectTo)
    return entry === null || entry.collection === from ? null : { entry: entry.id }
  }
  const family = site.families.get(site.collections.get(from)?.edition?.family ?? '')
  const name = family?.versions.find(
    (one) => one !== from && site.collections.get(one)?.edition?.key === redirectTo,
  )
  return name === undefined ? null : { collection: name }
}

async function targetFor(
  context: OperationContext,
  view: SiteDefinitionData,
  family: Family,
  name: string,
  input: { readonly collection: string; readonly redirectTo: string },
) {
  const at = `${input.collection}.versions.${name}.redirectTo`
  if (input.redirectTo.startsWith('/')) {
    const { assessCandidate, invalidCandidate } = await import('./candidate.ts')
    const made = assessCandidate(context.site.key, view)
    if (made.site === null) throw invalidCandidate('The deletion', made.problems)
    const site = made.site
    const to = await deletionTarget(context, site, name, input.redirectTo)
    if (to !== null) return { to }
    return problem(
      context,
      at,
      `is ${JSON.stringify(input.redirectTo)}, where the site publishes no page outside the version it deletes`,
      'Pass the path of a page another version or collection publishes, or the key of a version.',
    )
  }
  const other = versionNamed(family, input.collection, input.redirectTo)
  if (other.name === name) {
    return problem(context, at, 'names the version it deletes', 'Pass another version, or a path.')
  }
  if (other.edition.state !== 'ready' || other.edition.visibility === 'private') {
    const what = other.edition.state === 'ready' ? 'private' : other.edition.state
    return problem(
      context,
      at,
      `names ${JSON.stringify(other.edition.key)}, which is ${what}`,
      'Pass a ready version that readers see, or a path.',
    )
  }
  const missing = await context.store.unmatchedPages(context.site.key, name, other.name)
  if (missing.length > 0) {
    const shown = missing.slice(0, SHOWN).map((page) => `${page.locale}/${page.slugPath}`)
    const more = missing.length > SHOWN ? ` and ${missing.length - SHOWN} more` : ''
    return problem(
      context,
      at,
      `leaves pages with nowhere to go, as ${JSON.stringify(other.edition.key)} has none with their pageKey or at their path: ${shown.join(', ')}${more}`,
      `Publish them in ${JSON.stringify(other.edition.key)} first, or pass a path, where every page of the version then goes.`,
    )
  }
  return { to: { collection: other.name } }
}

export const deleteContentVersion: OperationHandler<'delete_content_version'> = async (
  input,
  context,
) => {
  const site = context.site.key
  const held = await context.store.changesetDefinition(site, input.changeset ?? null)
  if (held.definition === null) {
    throw internalError(context, `The site ${site} has no definition in its store.`)
  }
  const stored: unknown = JSON.parse(held.definition)
  const view = siteDefinitionData.parse(applied(stored, held.changes))
  const family = familyOf({ version: held.version, definition: view }, input.collection)
  const { name, edition } = versionNamed(family, input.collection, input.contentVersion)
  const at = `${input.collection}.versions.${name}`
  if (edition.state === 'deleted') return { outcome: 'unchanged', version: held.version }
  const others = Object.values(family.versions).filter(
    (one) => one.state !== 'deleted' && one.key !== edition.key,
  )
  if (others.length === 0) {
    return problem(
      context,
      at,
      'is the only version of the collection',
      'Keep it: a collection with versions keeps one at least.',
    )
  }
  if (family.aliases['stable'] === edition.key) {
    return problem(
      context,
      at,
      'is the default version, which stable names',
      'Point stable at another ready version first, then delete this one.',
    )
  }
  const target = await targetFor(context, view, family, name, input)
  if (!('to' in target)) return target
  const path = ['contentVersions', input.collection, 'versions', name]
  const changes: DefinitionChange[] = [
    { path: [...path, 'state'], value: canonicalJson('deleted') },
    { path: [...path, 'redirectTo'], value: canonicalJson(input.redirectTo) },
    ...Object.entries(family.versions)
      .filter(([, one]) => one.state === 'deleted' && one.redirectTo === edition.key)
      .map(([other]) => ({
        path: ['contentVersions', input.collection, 'versions', other, 'redirectTo'],
        value: canonicalJson(input.redirectTo),
      })),
    ...Object.entries(family.aliases)
      .filter(([alias, key]) => alias !== 'stable' && key === edition.key)
      .map(([alias]) => ({
        path: ['contentVersions', input.collection, 'aliases', alias],
        value: null,
      })),
  ]
  if (input.changeset !== undefined) {
    return recorded(
      context,
      { version: held.version, definition: siteDefinitionData.parse(stored) },
      input.changeset,
      changes,
    )
  }
  goesLive(context, true, IN_A_CHANGESET)
  const { unmendedProblems } = await import('./candidate.ts')
  const problems = [...unmendedProblems(site, stored, applied(stored, changes))]
  if (problems.length > 0) return { outcome: 'invalid', problems }
  const made = definitionWrite(
    site,
    { version: held.version, definition: held.definition, changes },
    context.clock.now().toISOString(),
  )
  if (made === 'none') return { outcome: 'unchanged', version: held.version }
  if (made === 'broken') {
    throw internalError(context, `The deletion of ${name} does not compile, past its checks.`)
  }
  await preparingHeld(context, stored, JSON.parse(made.write.definition))
  const deletions = made.deleted.map(({ from }) => ({ from, to: target.to }))
  const write = await withRedirects(context, { ...made.write, deletions }, null)
  if (write === null || (await context.store.writeDefinition(site, write)) === 'conflict') {
    return conflict(held.version, (await context.store.changesetDefinition(site, null)).version)
  }
  await mirrored(context, made.before, write)
  return { outcome: 'updated', version: held.version + 1 }
}

function editionNamed(
  site: ResolvedSite,
  collection: string,
  key: string,
): { readonly name: string; readonly edition: ResolvedEdition } {
  const family = site.families.get(collection)
  if (family === undefined) {
    throw new HollwareError(
      site.collections.has(collection) ? 'invalid_input' : 'unknown_collection',
      `The site has no collection ${JSON.stringify(collection)} with versions.`,
      'Name a collection with versions, as describe_site lists it.',
    )
  }
  for (const name of family.versions) {
    const edition = site.collections.get(name)?.edition
    if (edition?.key === key) return { name, edition }
  }
  throw new HollwareError(
    family.aliases.has(key) ? 'invalid_input' : 'unknown_content_version',
    `The collection ${JSON.stringify(collection)} has no version with the key ${JSON.stringify(key)}.`,
    'Pass the key of a version, never an alias, as describe_site lists them.',
  )
}

export const restoreContentVersion: OperationHandler<'restore_content_version'> = async (
  input,
  context,
) => {
  personInTheLoop(context, 'restore a version of the content')
  const site = context.site.key
  const target = await context.store.findRelease(site, input.release)
  if (target === null) return { outcome: 'not_found' }
  const { name, edition } = editionNamed(context.site, input.collection, input.contentVersion)
  if (edition.state !== 'ready') {
    throw new HollwareError(
      'invalid_input',
      `The version ${JSON.stringify(edition.key)} of ${JSON.stringify(input.collection)} is ${edition.state}, so it has no entries to restore.`,
      edition.state === 'deleted'
        ? 'When a ChangeSet deleted it, roll the site back with rollback_release to the release before that one, which brings it back with its paths and undoes whatever went live since.'
        : 'Wait until its copy ends, then restore it.',
    )
  }
  if (edition.maintenance === 'archived') {
    throw new HollwareError(
      'archived',
      `The version ${JSON.stringify(edition.key)} of ${JSON.stringify(input.collection)} is archived: its entries are read, never written.`,
      'Take it out of the archive with update_content_version first, then restore it.',
    )
  }
  const plan = await context.store.rollbackPlan(site, target.release)
  const planned = plan.entries.filter((entry) => entry.collection === name)
  const redirects = plan.redirects.filter(
    ({ before, now }) => before?.collection === name || now?.collection === name,
  )
  if (planned.length === 0 && redirects.length === 0) return { outcome: 'unchanged' }
  const { layoutsHeld, liveSite } = await import('./rollback-check.ts')
  const live = liveSite(context, plan.definition.definition)
  await layoutsHeld(context, planned, live, live)
  const { entries, trees } = restoredEntries(planned, context.clock.now().toISOString(), live, live)
  const written = await context.store.restoreEdition(site, {
    base: plan.base,
    actor: actorOf(context),
    entries,
    redirects,
    trees,
    basis: { version: plan.definition.version },
  })
  if (written.outcome !== 'restored') return { outcome: written.outcome }
  const events = entries.flatMap(({ event }) => (event === null ? [] : [event.id]))
  if (events.length > 0) context.notify?.(events)
  return {
    outcome: 'restored',
    restored: entries.filter(({ event }) => event !== null).map(({ id }) => id),
  }
}
