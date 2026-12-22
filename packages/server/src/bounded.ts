import { HollwareError, type EntryFacts, type EntryRef } from '@hollware/core'
import type { TokenBounds } from './auth/types.ts'
import { generationOf } from './ops/generation.ts'
import type { OperationContext } from './ops/types.ts'
import type { ContentStore, StoredEntry } from './ports.ts'

type Place = Pick<StoredEntry, 'collection' | 'slugPath'>
type Run = (input: object, context: OperationContext) => Promise<unknown>

export const outside = (bounds: TokenBounds): HollwareError =>
  new HollwareError(
    'insufficient_scope',
    `This token reaches only entries of ${bounds.collections?.join() ?? 'any collection'} under ${bounds.paths?.join() ?? 'any path'}${bounds.changeset === null ? '' : ` in ${bounds.changeset}`}, by the operations made for it.`,
    'Name what lies within the bounds of the token, or ask an owner for a token that reaches it.',
  )

export const pathIn = (bounds: TokenBounds, path: string): boolean =>
  bounds.paths?.some((one) => path === one || path.startsWith(`${one}/`)) ?? true

const collectionIn = (bounds: TokenBounds, collection: string): boolean =>
  bounds.collections?.includes(collection.split('@')[0] ?? '') ?? true

const placeIn = (bounds: TokenBounds, place: Place): boolean =>
  collectionIn(bounds, place.collection) && pathIn(bounds, place.slugPath)

const away = (bounds: TokenBounds, value: unknown): boolean => {
  const place = Object(value)
  return (
    typeof place.slugPath === 'string' &&
    typeof place.collection === 'string' &&
    place.id.startsWith('ent_') &&
    !placeIn(bounds, place)
  )
}

export function scrub(bounds: TokenBounds, value: unknown): unknown {
  if (Array.isArray(value)) {
    return value
      .filter((one) => !away(bounds, one) && !away(bounds, Object(one).entry))
      .map((one) => scrub(bounds, one))
  }
  if (typeof value !== 'object' || value === null) return value
  if (away(bounds, value)) throw outside(bounds)
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, scrub(bounds, one)]))
}

const confined = (store: ContentStore, bounds: TokenBounds): ContentStore => {
  const fact = (ref: EntryRef, found: EntryFacts | null) =>
    found !== null &&
    placeIn(bounds, { collection: ref.collection, slugPath: found.slugPath ?? '' })
      ? found
      : null
  return new Proxy(store, {
    get: (target, key) =>
      key === 'lookup'
        ? (site: string, changeset?: string | null) => {
            const lookup = target.lookup(site, changeset)
            return {
              lookupMany: async (refs: readonly EntryRef[]) =>
                (await lookup.lookupMany(refs)).map((found, at) =>
                  fact(refs[at] ?? { collection: '', locale: '', slug: '' }, found),
                ),
              translations: async (collection: string, group: string) =>
                (await lookup.translations(collection, group)).filter((one) => fact(one, one)),
            }
          }
        : Reflect.get(target, key),
  })
}

const BY_ENTRY = [
  'update_draft',
  'update_fields',
  'update_section',
  'insert_section',
  'move_section',
  'delete_section',
  'move_entry',
]

const READS = ['get_entry', 'list_entries', 'search', 'describe_site', 'validate']

const WHOLE = ['get_changeset', 'request_review', 'abandon_changeset']

export async function admit(
  name: string,
  input: object,
  given: OperationContext,
  bounds: TokenBounds,
  run: Run,
): Promise<unknown> {
  const context = { ...given, store: confined(given.store, bounds) }
  const { store, principal } = context
  const site = context.site.key
  const refuse = (): never => {
    throw outside(bounds)
  }
  const text = (key: string, from: object = input): string | null => {
    const value: unknown = Reflect.get(from, key)
    return typeof value === 'string' ? value : null
  }
  const placed = async (id: string, changeset: string | null): Promise<StoredEntry> => {
    const found = (
      await Promise.all([
        changeset === null ? null : store.findEntryByIdIn(site, changeset, id),
        store.findEntryById(site, id, 'head'),
        store.findEntryById(site, id, 'published'),
      ])
    ).flatMap((one) => (one === null ? [] : [one.entry]))
    const [first] = found
    if (first === undefined || !found.every((one) => placeIn(bounds, one))) throw outside(bounds)
    return first
  }
  const under = async (
    place: Pick<StoredEntry, 'collection' | 'locale'>,
    slug: string,
    changeset: string | null,
  ) => {
    const ref = { collection: place.collection, locale: place.locale, slug }
    const found = await (changeset === null
      ? store.findEntry(site, ref, 'head')
      : store.findEntryIn(site, changeset, ref))
    if (found?.entry.collection !== place.collection) refuse()
    return `${found?.entry.slugPath}/`
  }
  const collection = text('collection')
  const id = text('id')
  const changeset = text(
    name === 'get_changeset' || name === 'abandon_changeset' ? 'id' : 'changeset',
  )
  if (
    (collection !== null && !collectionIn(bounds, collection)) ||
    (changeset === null && bounds.changeset !== null && !READS.includes(name)) ||
    Reflect.get(input, 'related') === true ||
    Reflect.get(input, 'references') === true
  ) {
    refuse()
  }
  let scoped: OperationContext = context
  if (changeset !== null) {
    const held = await store.findChangeset(site, changeset)
    const own =
      principal.kind === 'token' &&
      bounds.changeset === null &&
      held?.createdByToken === principal.tokenId
    if (!own && (changeset !== bounds.changeset || name === 'abandon_changeset')) refuse()
    if (WHOLE.includes(name)) {
      const whole = await generationOf(context, changeset)
      if (
        whole === null ||
        whole.definition.changes.length > 0 ||
        whole.items.some(
          (item) =>
            !placeIn(bounds, item.entry) ||
            !pathIn(bounds, item.basePlace ?? item.entry.slugPath) ||
            !pathIn(bounds, item.movedFrom?.slugPath ?? item.entry.slugPath),
        )
      ) {
        refuse()
      }
      scoped = {
        ...context,
        pinned: {
          changeset,
          generation: whole?.changeset.generation ?? 0,
          hash: whole?.hash ?? '',
        },
      }
    }
  }
  if (name === 'request_review') {
    const unpublish: unknown = Reflect.get(input, 'unpublish')
    const group: unknown = Reflect.get(input, 'group')
    if (Array.isArray(unpublish) && unpublish.length > 0) refuse()
    for (const one of [input, ...(Array.isArray(group) ? group : [])]) {
      const named = text('id', Object(one))
      if (named !== null) await placed(named, null)
    }
  }
  const source: unknown = Reflect.get(input, 'translatedFrom')
  if (source !== undefined) {
    const revision = text('revision', Object(source))
    const found = revision === null ? null : await store.findRevision(site, revision)
    await placed(found?.entryId ?? '', changeset)
  }
  if (name === 'validate' && id !== null) await placed(id, changeset)
  if (name === 'create_draft') {
    const parent = text('parent')
    const path = `${parent === null ? '' : await under({ collection: collection ?? '', locale: text('locale') ?? '' }, parent, changeset)}${text('slug')}`
    if (!pathIn(bounds, path)) refuse()
  }
  if (BY_ENTRY.includes(name)) {
    const entry = await placed(id ?? '', changeset)
    if (name === 'move_entry') {
      const parent: unknown = Reflect.get(input, 'parent')
      const path = `${
        parent === undefined
          ? entry.slugPath.slice(0, entry.slugPath.lastIndexOf('/') + 1)
          : typeof parent === 'string'
            ? await under(entry, parent, changeset)
            : ''
      }${text('slug') ?? entry.slug}`
      if (!pathIn(bounds, path)) refuse()
    }
  }
  const raw = Object(await listed(name, input, bounds, (one) => run(one, scoped)))
  if (name === 'get_entry' && away(bounds, raw.entry)) return { outcome: 'not_found' }
  const { ancestors: _ancestors, alternates: _alternates, ...answer } = Object(scrub(bounds, raw))
  if (name !== 'describe_site') return answer
  const { layouts: _layouts, ...described } = answer.site
  return {
    ...answer,
    site: {
      ...described,
      collections: described.collections.filter((one: { name: string }) =>
        collectionIn(bounds, one.name),
      ),
    },
  }
}

async function listed(
  name: string,
  input: object,
  bounds: TokenBounds,
  call: (input: object) => Promise<unknown>,
): Promise<unknown> {
  if (name !== 'list_entries' || bounds.paths === null) return call(input)
  const entries: unknown[] = []
  let asked = input
  for (let page = 0; page < 10; page += 1) {
    const answer = Object(await call(asked))
    const all: unknown[] = answer.entries
    entries.push(...all.filter((one) => !away(bounds, one)))
    if (answer.nextCursor === null || !away(bounds, all.at(-1))) return { ...answer, entries }
    asked = { ...input, cursor: answer.nextCursor }
  }
  throw outside(bounds)
}
