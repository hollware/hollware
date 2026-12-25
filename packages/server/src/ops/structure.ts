import {
  canonicalJson,
  compileSites,
  describeCatalog,
  HollwareError,
  siteDefinitionData,
  type SiteDefinitionData,
} from '@hollware/core'
import type { CopyJob, Structure, StructureActor } from '../ports.ts'
import { actorOf } from './actor.ts'
import {
  assessCandidate,
  compileCandidate,
  governedKept,
  type Problem,
  unmendedProblems,
} from './candidate.ts'
import { internalError } from './errors.ts'
import { preparingHeld } from './preparing.ts'
import { siteEventFor } from './event.ts'
import type { OperationContext, OperationHandler } from './types.ts'

export const IMPACT_SAMPLE = 500

const EXAMPLES = 3

export function structureOf(context: OperationContext): Structure {
  if (context.structure === undefined) {
    throw internalError(
      context,
      'An operation on the structure ran where the structure is not reachable.',
    )
  }
  return context.structure
}

function actor(context: OperationContext): StructureActor {
  const { userId, meta } = actorOf(context)
  return { userId, meta }
}

type Problems = { path: string; message: string; fix: string }[]

export function problemsOf(key: string, definition: unknown): Problems {
  const made = compileCandidate(key, definition)
  return 'problems' in made ? [...made.problems] : []
}

async function impactOf(
  context: OperationContext,
  store: Structure['store'],
  current: SiteDefinitionData,
  next: SiteDefinitionData,
) {
  const site = context.site.key
  const counts = await store.counts(site)
  const removedCollections = Object.keys(current.collections)
    .filter((name) => next.collections[name] === undefined)
    .map((name) => ({ name, entries: counts.byCollection.get(name) ?? 0 }))
    .filter((removed) => removed.entries > 0)
  const removedLocales = current.locales
    .filter((locale) => !next.locales.includes(locale))
    .map((locale) => ({ locale, entries: counts.byLocale.get(locale) ?? 0 }))
    .filter((removed) => removed.entries > 0)
  const compiled = compileSites({ [site]: next }).sites.get(site)
  const refused: { collection: string; entries: number; examples: string[] }[] = []
  for (const [name, collection] of Object.entries(next.collections)) {
    const before = current.collections[name]
    if (before === undefined || canonicalJson(before.schema) === canonicalJson(collection.schema))
      continue
    const schema = compiled?.collections.get(name)?.schema
    if (schema === undefined) continue
    const slugs: string[] = []
    for (const entry of await store.frontmatters(site, name, IMPACT_SAMPLE)) {
      const result = await schema['~standard'].validate(entry.frontmatter)
      if (result.issues !== undefined) slugs.push(entry.slug)
    }
    if (slugs.length > 0)
      refused.push({ collection: name, entries: slugs.length, examples: slugs.slice(0, EXAMPLES) })
  }
  return { removedCollections, removedLocales, refused }
}

export async function currentOf(context: OperationContext) {
  const stored = await structureOf(context).store.read(context.site.key)
  if (stored === null) {
    throw internalError(
      context,
      `The site ${context.site.key} is served and has no definition in D1.`,
    )
  }
  return { version: stored.version, definition: siteDefinitionData.parse(stored.definition) }
}

export function conflict(sent: number, current: number) {
  return {
    outcome: 'conflict' as const,
    currentVersion: current,
    message: `The structure is at version ${current}, not ${sent}: it changed since you read it, so nothing was applied.`,
    fix: `Call get_structure again, apply your change to the definition it returns (version ${current}), and send it with version ${current}. An earlier update_site or set_collection of yours also moves the version.`,
  }
}

async function memberProblems(
  structure: Structure,
  site: string,
  next: SiteDefinitionData,
  current: SiteDefinitionData | null,
): Promise<Problems> {
  const changed = next.agents
    .map((agent, index) => ({ agent, index }))
    .filter(
      ({ agent }) =>
        !current?.agents.some(
          (before) => before.name === agent.name && before.member === agent.member,
        ),
    )
  if (changed.length === 0) return []
  const agents = await structure.store.agentMembers(site)
  return changed
    .filter(({ agent }) => !agents.has(agent.member))
    .map(({ agent, index }) => ({
      path: `sites.${site}.agents[${index}].member`,
      message: `is "${agent.member}", which is no agent member of the site`,
      fix: 'Make an agent member in the admin (Agents) or with `hollware agent add <name>`, and name its id.',
    }))
}

function lowered(current: SiteDefinitionData, next: SiteDefinitionData) {
  return Object.entries(next.collections).flatMap(([name, collection]) => {
    const before = current.collections[name]?.nesting?.maxDepth ?? 1
    const after = collection.nesting?.maxDepth ?? 1
    return current.collections[name] === undefined || after >= before
      ? []
      : [{ collection: name, maxDepth: after }]
  })
}

async function nestingProblems(
  context: OperationContext,
  current: SiteDefinitionData,
  next: SiteDefinitionData,
) {
  const problems: { path: string; message: string; fix: string }[] = []
  for (const { collection: name, maxDepth: after } of lowered(current, next)) {
    const deepest = await context.store.deepestDepth(context.site.key, name)
    if (deepest <= after) continue
    problems.push({
      path: `sites.${context.site.key}.collections.${name}.nesting`,
      message:
        after === 1
          ? `is flat, but entries of "${name}" are nested ${deepest} levels deep`
          : `allows ${after} levels, but entries of "${name}" are nested ${deepest} levels deep`,
      fix: `Move the deepest entries nearer the root with move_entry first, or keep maxDepth at ${deepest} or more.`,
    })
  }
  return problems
}

async function selectionsBroken(
  context: OperationContext,
  current: SiteDefinitionData,
  next: SiteDefinitionData,
) {
  const key = context.site.key
  const after = assessCandidate(key, next).site
  if (after === null) return { problems: [], scopes: [], warnings: {} }
  const { layoutDelta, layoutWarningsOf } = await import('./layout-breaks.ts')
  const delta = await layoutDelta(
    context,
    { before: assessCandidate(key, current).site, after },
    'published',
  )
  const { broken } = delta
  const problems =
    broken === null
      ? []
      : [
          {
            path: `sites.${key}.collections.${broken.collection}`,
            message:
              broken.field === null
                ? `would leave the published entry ${broken.entry} naming the recipe ${JSON.stringify(broken.recipe)}, which the site does not have`
                : `would leave the published entry ${broken.entry} naming the recipe ${JSON.stringify(broken.recipe)}, which binds ${JSON.stringify(broken.field)}, no field of the collection then`,
            fix: 'Keep the field, or name another recipe in the entry and publish it first.',
          },
        ]
  return { problems, scopes: delta.scopes, warnings: layoutWarningsOf(after, delta) }
}

async function routesTaken(
  context: OperationContext,
  current: SiteDefinitionData,
  next: SiteDefinitionData,
): Promise<readonly Problem[]> {
  const key = context.site.key
  const before = assessCandidate(key, current).site
  const after = assessCandidate(key, next).site
  if (before === null || after === null) return []
  const { takeovers } = await import('./route-owner.ts')
  return takeovers(structureOf(context).store, before, after)
}

function deletionsMoved(key: string, before: SiteDefinitionData, after: SiteDefinitionData) {
  const families = { ...before.contentVersions, ...after.contentVersions }
  return Object.keys(families).flatMap((family) => {
    const was = before.contentVersions[family]?.versions ?? {}
    const is = after.contentVersions[family]?.versions ?? {}
    const routesHeld = ({ collections }: SiteDefinitionData, name: string) =>
      Object.entries(collections[name]?.routes ?? {}).filter(
        ([locale]) => before.locales.includes(locale) && after.locales.includes(locale),
      )
    const held = (definition: SiteDefinitionData, versions: typeof was, name: string) => {
      const one = versions[name]
      if (one?.state !== 'deleted') return null
      const to = Object.keys(versions).find((other) => versions[other]?.key === one.redirectTo)
      return canonicalJson([
        one.key,
        one.redirectTo ?? null,
        to ?? null,
        Object.fromEntries(routesHeld(definition, name)),
        definition.collections[name]?.nesting ?? null,
        one.visibility,
      ])
    }
    return Object.keys({ ...was, ...is })
      .filter((name) => held(before, was, name) !== held(after, is, name))
      .map((name) => ({
        path: `sites.${key}.contentVersions.${family}.versions.${name}`,
        ...(held(before, was, name) === null
          ? {
              message:
                'is not deleted by a change of the definition, which redirects none of its pages',
              fix: 'Delete it with delete_content_version.',
            }
          : {
              message:
                'is deleted, and a change of the definition neither brings it back, removes it, changes who could read it nor moves where its pages go',
              fix: 'Send it as get_structure answers it, and leave the version its redirectTo names under the key it has.',
            }),
      }))
  })
}

async function stableMoving(
  context: OperationContext,
  current: SiteDefinitionData,
  next: SiteDefinitionData,
): Promise<{ readonly seq: number | null } | { readonly problems: Problem[] }> {
  const key = context.site.key
  const was = assessCandidate(key, current).site
  const now = assessCandidate(key, next).site
  if (was === null || now === null) return { seq: null }
  const { openedIn, stableOf, stableReferrers, unwritten } = await import('./referrers.ts')
  const families = new Set([...was.families.keys(), ...now.families.keys()])
  const held = async (name: string) =>
    was.collections.has(name) ||
    (await context.store.listEntries(key, { collection: name, view: 'published', limit: 1 }))
      .entries.length > 0
  let opens = false
  for (const { name } of openedIn(was, now)) opens ||= await held(name)
  if (![...families].some((family) => stableOf(was, family) !== stableOf(now, family)) && !opens) {
    return { seq: null }
  }
  const { activationSeq } = await context.store.productionBase(key)
  const [lost] = (
    await stableReferrers(context, unwritten(was, now), context.store.lookup(key))
  ).filter(({ verdict }) => !verdict.ok)
  if (lost === undefined) return { seq: activationSeq }
  const { collection, locale, slug } = lost.entry
  return {
    problems: [
      {
        path: `sites.${key}.contentVersions`,
        message: `would leave ${collection}/${locale}/${slug} with a reference or a link to a page readers cannot open`,
        fix: 'Publish that page first, or change the reference or the link.',
      },
    ],
  }
}

export async function change(
  context: OperationContext,
  version: number,
  given: SiteDefinitionData,
  confirm: boolean,
  job?: CopyJob,
) {
  const structure = structureOf(context)
  const current = await currentOf(context)
  const governed = governedKept(context.site.key, current.definition, given)
  if ('problems' in governed) {
    return { outcome: 'invalid' as const, problems: [...governed.problems] }
  }
  const next = siteDefinitionData.parse(governed.next)
  const problems = [...unmendedProblems(context.site.key, current.definition, next)]
  if (problems.length > 0) return { outcome: 'invalid' as const, problems }
  if (current.version !== version) return conflict(version, current.version)
  const moved = deletionsMoved(context.site.key, current.definition, next)
  if (moved.length > 0) return { outcome: 'invalid' as const, problems: moved }
  const members = await memberProblems(structure, context.site.key, next, current.definition)
  if (members.length > 0) return { outcome: 'invalid' as const, problems: members }
  const nesting = await nestingProblems(context, current.definition, next)
  if (nesting.length > 0) return { outcome: 'invalid' as const, problems: nesting }
  if (canonicalJson(current.definition) === canonicalJson(next)) {
    return { outcome: 'unchanged' as const, version }
  }
  await preparingHeld(context, current.definition, next, job?.target)
  const moving = await stableMoving(context, current.definition, next)
  if ('problems' in moving) return { outcome: 'invalid' as const, problems: moving.problems }
  const selections = await selectionsBroken(context, current.definition, next)
  if (selections.problems.length > 0) {
    return { outcome: 'invalid' as const, problems: selections.problems }
  }
  const routes = await routesTaken(context, current.definition, next)
  if (routes.length > 0) {
    return { outcome: 'invalid' as const, problems: [...routes] }
  }
  const impact = await impactOf(context, structure.store, current.definition, next)
  const touches =
    impact.removedCollections.length + impact.removedLocales.length + impact.refused.length
  if (touches > 0 && !confirm) return { outcome: 'needs_confirmation' as const, impact }
  const event = siteEventFor({
    site: context.site.key,
    at: context.clock.now().toISOString(),
    definitions: [current.definition, next],
  })
  const written = await structure.store.write({
    site: context.site.key,
    expected: version,
    definition: next,
    actor: actor(context),
    event,
    depths: lowered(current.definition, next),
    layouts: selections.scopes,
    ...(moving.seq === null ? {} : { seq: moving.seq }),
    ...(job === undefined ? {} : { job }),
  })
  if (written === 'guarded') {
    const problems = [
      ...(await nestingProblems(context, current.definition, next)),
      ...(await selectionsBroken(context, current.definition, next)).problems,
      ...(await routesTaken(context, current.definition, next)),
    ]
    return problems.length > 0
      ? { outcome: 'invalid' as const, problems }
      : conflict(version, (await currentOf(context)).version)
  }
  if (written === 'conflict') {
    return conflict(version, (await currentOf(context)).version)
  }
  context.notify?.([event.id])
  await structure.changed()
  return {
    outcome: 'updated' as const,
    version: version + 1,
    ...selections.warnings,
  }
}

function originOnly(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return ''
  }
}

export const getStructure: OperationHandler<'get_structure'> = async (_input, context) => {
  const current = await currentOf(context)
  const scopes: readonly string[] = context.principal.scopes
  const owner = scopes.includes('schema:admin')
  const definition = owner
    ? current.definition
    : {
        ...current.definition,
        events: {
          ...current.definition.events,
          webhooks: current.definition.events.webhooks.map((webhook) => ({
            ...webhook,
            url: originOnly(webhook.url),
          })),
        },
        agents: current.definition.agents.map((agent) =>
          agent.delivery.kind === 'webhook'
            ? { ...agent, delivery: { ...agent.delivery, url: originOnly(agent.delivery.url) } }
            : agent,
        ),
      }
  return {
    outcome: 'ok',
    site: context.site.key,
    version: current.version,
    definition,
    catalog: describeCatalog(),
  }
}

export const updateSite: OperationHandler<'update_site'> = async (input, context) =>
  change(context, input.version, input.definition, input.confirm)

export const setCollection: OperationHandler<'set_collection'> = async (input, context) => {
  const current = await currentOf(context)
  const collections = { ...current.definition.collections }
  if (input.collection === null) delete collections[input.name]
  else collections[input.name] = input.collection
  return change(context, input.version, { ...current.definition, collections }, input.confirm)
}

const SLUG = /:slug(?![A-Za-z0-9_])/

export async function versionNumber(
  context: OperationContext,
  definition: SiteDefinitionData,
  family: string,
  given: number,
): Promise<number> {
  const named = [
    ...Object.keys(definition.collections),
    ...Object.keys(definition.contentVersions[family]?.versions ?? {}),
  ].flatMap((name) =>
    name.startsWith(`${family}@`) ? [Number(name.slice(family.length + 1)) + 1] : [],
  )
  const held = await context.store.versionsHeld(context.site.key, family)
  return Math.max(given, held + 1, ...named.filter(Number.isInteger))
}

export const enableContentVersions: OperationHandler<'enable_content_versions'> = async (
  input,
  context,
) => {
  const current = await currentOf(context)
  const name = input.collection
  const collection = current.definition.collections[name]
  if (collection === undefined) {
    throw new HollwareError(
      'unknown_collection',
      `The site has no collection ${JSON.stringify(name)}.`,
      `Use one of its collections: ${Object.keys(current.definition.collections).join(', ')}.`,
    )
  }
  if ((context.site.collections.get(name)?.edition ?? null) !== null) {
    return {
      outcome: 'invalid',
      problems: [
        {
          path: `sites.${context.site.key}.collections.${name}`,
          message: 'has versions already',
          fix: 'Leave it as it is: its versions are already enabled.',
        },
      ],
    }
  }
  const routes =
    input.routes ??
    Object.fromEntries(
      Object.entries(collection.routes).map(([locale, route]) => [
        locale,
        route.replace(SLUG, ':contentVersion/:slug'),
      ]),
    )
  const next: SiteDefinitionData = {
    ...current.definition,
    collections: { ...current.definition.collections, [name]: { ...collection, routes } },
    contentVersions: {
      ...current.definition.contentVersions,
      [name]: {
        urlStrategy: input.urlStrategy,
        next: await versionNumber(context, current.definition, name, 2),
        aliases: { stable: input.key },
        versions: {
          [name]: {
            key: input.key,
            label: input.label ?? {},
            order: 1,
            copiedFrom: null,
            maintenance: 'supported',
            visibility: 'public',
            indexing: null,
            state: 'ready',
          },
        },
      },
    },
  }
  return change(context, current.version, next, false)
}

export const createSite: OperationHandler<'create_site'> = async (input, context) => {
  const structure = structureOf(context)
  const problems = problemsOf(input.key, input.definition)
  if (problems.length > 0) return { outcome: 'invalid', problems }
  const links = (await import('./menus.ts')).menuLinksOf(input.definition)
  if (links.length > 0) {
    return {
      outcome: 'invalid',
      problems: links.map((link) => ({
        path: `sites.${input.key}.menus.${link.menu}`,
        message: `links ${link.entry}, an entry a new site does not have`,
        fix: 'Link to a path, and link entries with set_menu once they are published.',
      })),
    }
  }
  const members = await memberProblems(structure, input.key, input.definition, null)
  if (members.length > 0) return { outcome: 'invalid', problems: members }
  const made = await structure.store.create({
    site: input.key,
    definition: input.definition,
    actor: actor(context),
  })
  if (made === 'taken') return { outcome: 'taken' }
  await structure.changed()
  structure.place?.(input.key)
  return { outcome: 'created', version: 1 }
}

async function owns(context: OperationContext, site: string): Promise<boolean> {
  return (await structureOf(context).store.roleOf(site, actor(context).userId)) === 'owner'
}

export const deleteSite: OperationHandler<'delete_site'> = async (input, context) => {
  const structure = structureOf(context)
  const stored = await structure.store.read(input.key)
  if (stored === null || stored.deletedAt !== null || !(await owns(context, input.key))) {
    return { outcome: 'not_found' }
  }
  if (!input.confirm) {
    const { byCollection } = await structure.store.counts(input.key)
    const entries = [...byCollection.values()].reduce((sum, count) => sum + count, 0)
    return { outcome: 'needs_confirmation', entries }
  }
  if (!(await structure.store.trash(input.key, actor(context)))) return { outcome: 'not_found' }
  await structure.changed()
  return { outcome: 'trashed' }
}

export const restoreSite: OperationHandler<'restore_site'> = async (input, context) => {
  const structure = structureOf(context)
  const stored = await structure.store.read(input.key)
  if (stored === null || stored.deletedAt === null || !(await owns(context, input.key))) {
    return { outcome: 'not_found' }
  }
  if (!(await structure.store.restore(input.key, actor(context)))) return { outcome: 'not_found' }
  await structure.changed()
  return { outcome: 'restored' }
}

export const makeWebhookSecret: OperationHandler<'make_webhook_secret'> = async (
  input,
  context,
) => {
  const structure = structureOf(context)
  const { definition } = await currentOf(context)
  const webhook = definition.events.webhooks.find((candidate) => candidate.name === input.webhook)
  const agent = definition.agents.find((candidate) => candidate.name === input.webhook)
  const name =
    webhook !== undefined && webhook.secret === undefined
      ? `webhook:${webhook.name}`
      : webhook === undefined &&
          agent !== undefined &&
          agent.delivery.kind === 'webhook' &&
          agent.delivery.secret === undefined
        ? `agent:${agent.name}`
        : null
  if (name === null) return { outcome: 'not_found' }
  const secret = (await structure.secrets?.make(context.site.key, name)) ?? null
  return secret === null ? { outcome: 'unavailable' } : { outcome: 'made', secret }
}
