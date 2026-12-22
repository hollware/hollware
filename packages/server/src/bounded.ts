import { HollwareError, type EntryFacts, type EntryRef, type Violation } from '@hollware/core'
import type { TokenBounds } from './auth/types.ts'
import { generationOf } from './ops/generation.ts'
import type { OperationContext } from './ops/types.ts'
import type { ContentStore, StoredEntry, View } from './ports.ts'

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

const shaped = (value: unknown): value is Place & { id: string } => {
  const place = Object(value)
  return (
    typeof place.slugPath === 'string' &&
    typeof place.collection === 'string' &&
    typeof place.id === 'string' &&
    place.id.startsWith('ent_')
  )
}

const away = (bounds: TokenBounds, value: unknown): boolean =>
  shaped(value) && !placeIn(bounds, value)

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

function unrouted(given: unknown) {
  const answer = Object(given)
  const lists = (...keys: string[]) => keys.flatMap((key) => answer[key] ?? [])
  for (const one of [
    ...lists('entry', 'entries', 'related', 'ported', 'unchanged'),
    ...Object.values<object>(Object(answer.references)).flat(),
    ...lists('referrers', 'items', 'conflicts', 'results').map((held) => held?.entry),
  ])
    if (one?.path) one.path = null
  for (const held of lists('results')) if (held?.passage) held.passage.url = null
  if (answer.redirect) answer.redirect = { ...answer.redirect, fromPath: null, toPath: null }
  return answer
}

const located = async (
  store: ContentStore,
  site: string,
  id: string,
  changeset: string | null,
): Promise<StoredEntry[]> =>
  (
    await Promise.all([
      changeset === null ? null : store.findEntryByIdIn(site, changeset, id),
      store.findEntryById(site, id, 'head'),
      store.findEntryById(site, id, 'published'),
    ])
  ).flatMap((one) => (one === null ? [] : [one.entry]))

async function reaches(
  store: ContentStore,
  site: string,
  bounds: TokenBounds,
  id: string,
  changeset: string | null,
): Promise<StoredEntry | null> {
  const found = await located(store, site, id, changeset)
  return found.every((one) => placeIn(bounds, one)) ? (found[0] ?? null) : null
}

interface Written {
  readonly translationGroup?: unknown
  readonly collection?: string
  readonly entryId?: unknown
}

const writtenIn = (value: unknown, depth: number): Written[] => {
  if (depth === 0 || typeof value !== 'object' || value === null) return []
  const own = 'revision' in value || 'port' in value ? [value as Written] : []
  return [...own, ...Object.values(value).flatMap((one) => writtenIn(one, depth - 1))]
}

const confined = (store: ContentStore, bounds: TokenBounds, hid: { on: boolean }): ContentStore => {
  const fact = <F extends EntryFacts>(ref: EntryRef, found: F | null): F | null => {
    const place = { collection: ref.collection, slugPath: found?.slugPath ?? '' }
    if (found === null || placeIn(bounds, place)) return found
    const above = bounds.paths?.some((one) => one.startsWith(`${place.slugPath}/`)) === true
    return above && collectionIn(bounds, place.collection)
      ? { ...found, status: 'published' }
      : null
  }
  const checked = async (site: string, changeset: string | null, written: Written) => {
    const { entryId, translationGroup } = written
    const entry =
      typeof entryId === 'string' ? await reaches(store, site, bounds, entryId, changeset) : null
    if (typeof entryId === 'string' && entry === null) throw outside(bounds)
    if (typeof translationGroup !== 'string') return
    const views: View[] = ['head', 'published', ...(changeset === null ? [] : [{ changeset }])]
    const all = await Promise.all(
      views.map((view) =>
        store.listTranslations(
          site,
          written.collection ?? entry?.collection ?? '',
          translationGroup,
          view,
        ),
      ),
    )
    if (!all.flat().every(({ entry }) => placeIn(bounds, entry))) throw outside(bounds)
  }
  return new Proxy(store, {
    get: (target, key) => {
      const real: unknown = Reflect.get(target, key)
      if (key === 'within') {
        return (...args: Parameters<ContentStore['within']>) =>
          confined(target.within(...args), bounds, hid)
      }
      if (key === 'listTranslations') {
        return async (...args: Parameters<ContentStore['listTranslations']>) => {
          const all = await target.listTranslations(...args)
          const kept = all.filter(({ entry }) => placeIn(bounds, entry))
          hid.on ||= kept.length < all.length
          return kept
        }
      }
      if (key === 'holderOfGroup') {
        return async (...args: Parameters<ContentStore['holderOfGroup']>) => {
          const holder = await target.holderOfGroup(...args)
          const [site, changeset] = args
          return holder !== null && (await reaches(target, site, bounds, holder, changeset))
            ? holder
            : null
        }
      }
      if (key === 'lookup') {
        return (site: string, changeset?: string | null) => {
          const lookup = target.lookup(site, changeset)
          return {
            lookupMany: async (refs: readonly EntryRef[]) =>
              (await lookup.lookupMany(refs)).map((found, at) =>
                fact(refs[at] ?? { collection: '', locale: '', slug: '' }, found),
              ),
            translations: async (collection: string, group: string) =>
              (await lookup.translations(collection, group)).flatMap((one) => fact(one, one) ?? []),
          }
        }
      }
      if (typeof real !== 'function') return real
      return (...args: unknown[]) => {
        const [site, changeset] = args
        const writes = writtenIn(args, 4)
        if (writes.length === 0) return Reflect.apply(real, target, args)
        return (async () => {
          for (const written of writes) {
            await checked(String(site), typeof changeset === 'string' ? changeset : null, written)
          }
          return Reflect.apply(real, target, args)
        })()
      }
    },
  })
}

const ID = /(?:ent|rev)_[0-9A-HJKMNP-TV-Z]{26}/g

const CONTENT = new Set(['markdown', 'frontmatter'])

export const ENTRY_CONTRACTS: ReadonlySet<string> = new Set([
  'entry-parent',
  'internal-links-resolve',
  'reference',
  'translation-pair',
  'unique-slug',
  'unique-translation',
])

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

const PINNED = ['get_changeset', 'request_review', 'abandon_changeset']

const WHOLE = [...PINNED, 'port_change', 'resolve_item']

export async function admit(
  name: string,
  input: object,
  given: OperationContext,
  bounds: TokenBounds,
  run: Run,
): Promise<unknown> {
  const hid = { on: false }
  const context = { ...given, store: confined(given.store, bounds, hid) }
  const { store, principal } = context
  const site = context.site.key
  const refuse = (): never => {
    throw outside(bounds)
  }
  const text = (key: string, from: object = input): string | null => {
    const value: unknown = Reflect.get(from, key)
    return typeof value === 'string' ? value : null
  }
  const collection = text('collection')
  const id = text('id')
  const changeset = text(
    name === 'get_changeset' || name === 'abandon_changeset' || name === 'resolve_item'
      ? 'id'
      : 'changeset',
  )
  const placed = async (named: string, within = changeset): Promise<StoredEntry> =>
    (await reaches(given.store, site, bounds, named, within)) ?? refuse()
  const sourced = async (revision: string | null) => {
    const found = revision === null ? null : await given.store.findRevision(site, revision)
    await placed(found?.entryId ?? '')
  }
  const under = async (
    place: Pick<StoredEntry, 'collection' | 'locale'>,
    slug: string,
    within: string | null,
  ) => {
    const ref = { collection: place.collection, locale: place.locale, slug }
    const found = await (within === null
      ? store.findEntry(site, ref, 'head')
      : store.findEntryIn(site, within, ref))
    if (found?.entry.collection !== place.collection) refuse()
    return `${found?.entry.slugPath}/`
  }
  const foreign = async (value: unknown): Promise<boolean> => {
    const trusted = new Set<string>()
    const texts: string[] = []
    const targets: { readonly collection: string; readonly path: string | null }[] = []
    const walk = (one: unknown, key: string): void => {
      if (CONTENT.has(key)) return
      if (typeof one === 'string') texts.push(one)
      if (typeof one !== 'object' || one === null) return
      const place = Object(one)
      for (const shown of [one, place.entry]) {
        if (shaped(shown) && placeIn(bounds, shown)) trusted.add(shown.id).add(place.revision)
      }
      if (place.kind === 'dependency')
        targets.push({ collection: place.target.collection, path: place.path })
      for (const [at, next] of Object.entries(one)) walk(next, at)
    }
    walk(value, '')
    for (const found of new Set(texts.join(' ').match(ID))) {
      if (trusted.has(found)) continue
      const all = await given.store.placesOf(site, found)
      if (!all.every((one) => placeIn(bounds, one))) return true
    }
    return targets.some(
      (target) =>
        !collectionIn(bounds, target.collection) ||
        (target.path !== null && !pathIn(bounds, target.path)),
    )
  }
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
      for (const item of whole?.items ?? []) {
        await placed(item.entry.id)
        if (item.port !== null) await sourced(item.port.revision)
      }
      if (PINNED.includes(name)) {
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
  }
  if (name === 'request_review') {
    const unpublish: unknown = Reflect.get(input, 'unpublish')
    const group: unknown = Reflect.get(input, 'group')
    if (Array.isArray(unpublish) && unpublish.length > 0) refuse()
    for (const one of [input, ...(Array.isArray(group) ? group : [])]) {
      const entry = text('id', Object(one))
      if (entry !== null) await placed(entry, null)
    }
  }
  const source: unknown = Reflect.get(input, 'translatedFrom')
  const asked = source === undefined ? null : text('revision', Object(source))
  if (asked !== null) await sourced(asked)
  if (name === 'port_change') await sourced(text('revision'))
  if (name === 'validate' && id !== null) await placed(id)
  if (name === 'create_draft') {
    const parent = text('parent')
    const locale = text('locale') ?? ''
    const path = `${parent === null ? '' : await under({ collection: collection ?? '', locale }, parent, changeset)}${text('slug')}`
    if (!pathIn(bounds, path)) refuse()
    if (context.site.collections.get(collection ?? '')?.singleton === true) {
      const held = await given.store.listEntries(site, {
        collection: collection ?? '',
        locale,
        view: 'head',
        limit: 1,
      })
      if (held.entries.some(({ entry }) => !placeIn(bounds, entry))) refuse()
    }
  }
  const moving = BY_ENTRY.includes(name) ? await placed(id ?? '') : null
  const slug = text('slug') ?? moving?.slug ?? ''
  if (name === 'move_entry' && moving !== null) {
    const parent: unknown = Reflect.get(input, 'parent')
    const path = `${
      parent === undefined
        ? moving.slugPath.slice(0, moving.slugPath.lastIndexOf('/') + 1)
        : typeof parent === 'string'
          ? await under(moving, parent, changeset)
          : ''
    }${slug}`
    if (!pathIn(bounds, path)) refuse()
  }
  const guarded = async (one: object) => {
    try {
      return await run(one, scoped)
    } catch (error) {
      if (error instanceof HollwareError && (hid.on || (await foreign([error.message, error.fix]))))
        refuse()
      throw error
    }
  }
  const raw = Object(await listed(name, input, bounds, guarded, context))
  if (name === 'get_entry' && away(bounds, raw.entry)) return { outcome: 'not_found' }
  if (moving !== null && raw.outcome === 'taken') {
    const holder = await given.store.findEntry(
      site,
      { collection: moving.collection, locale: moving.locale, slug },
      'head',
    )
    if (holder === null || !placeIn(bounds, holder.entry)) refuse()
  }
  const { ancestors: _ancestors, alternates: _alternates, ...answer } = unrouted(scrub(bounds, raw))
  const shown = told(name, answer, context, bounds)
  if (await foreign(shown)) refuse()
  return shown
}

function told(name: string, given: object, context: OperationContext, bounds: TokenBounds): object {
  const answer = Object(given)
  if (name === 'get_entry' && answer.entry !== undefined) {
    const rules = context.site.collections.get(answer.entry.collection)?.contracts ?? []
    const kept = (one: Violation) =>
      !ENTRY_CONTRACTS.has(
        rules.find((rule) => rule.id === one.contract)?.rule?.name ?? one.contract,
      )
    const judged = (verdict: { errors: Violation[]; warnings: Violation[] }) => {
      const errors = verdict.errors.filter(kept)
      return {
        ...verdict,
        ok: errors.length === 0,
        errors,
        warnings: verdict.warnings.filter(kept),
      }
    }
    const { verdict, lastPublication } = answer.entry
    return {
      ...answer,
      entry: {
        ...answer.entry,
        verdict: judged(verdict),
        lastPublication:
          lastPublication === null
            ? null
            : { ...lastPublication, verdict: judged(lastPublication.verdict) },
      },
    }
  }
  if (name !== 'describe_site') return answer
  const { key, locales, defaultLocale, styleGuide, contracts, collections } = answer.site
  const reached = (target: unknown) => typeof target !== 'string' || collectionIn(bounds, target)
  const kept = (value: unknown): unknown =>
    typeof value !== 'object' || value === null
      ? value
      : Array.isArray(value)
        ? value.map(kept)
        : Object.fromEntries(
            Object.entries(value).flatMap(([at, one]) => {
              const { reference, ...rest } = Object(one)
              return at !== 'x-hollware' || reached(reference?.collection)
                ? [[at, kept(one)]]
                : Object.keys(rest).length === 0
                  ? []
                  : [[at, rest]]
            }),
          )
  const ruled = (family: string, id: string) =>
    [...context.site.collections.values()].some(
      (one) =>
        one.name.split('@')[0] === family &&
        one.contracts.some((rule) => rule.id === id && !reached(rule.rule?.params.collection)),
    )
  return {
    ...answer,
    site: {
      key,
      locales,
      defaultLocale,
      url: null,
      styleGuide,
      contracts,
      collections: collections.flatMap((one: { name: string; contracts: { id: string }[] }) =>
        collectionIn(bounds, one.name)
          ? [
              {
                ...Object(
                  kept({
                    ...one,
                    contracts: one.contracts.filter((rule) => !ruled(one.name, rule.id)),
                  }),
                ),
                routes: {},
              },
            ]
          : [],
      ),
    },
  }
}

export const unsealable = (): HollwareError =>
  new HollwareError(
    'unavailable',
    'This Hollware cannot seal a cursor: it has no HOLLWARE_SECRET of 32 characters or more.',
    'Set the Worker secret HOLLWARE_SECRET (`hollware deploy` makes one), then ask again.',
  )

async function listed(
  name: string,
  input: object,
  bounds: TokenBounds,
  call: (input: object) => Promise<unknown>,
  { sealer, principal }: OperationContext,
): Promise<unknown> {
  if (name !== 'list_entries' || bounds.paths === null) return call(input)
  if (sealer === undefined) throw unsealable()
  const place = `list_entries ${String(Reflect.get(principal, 'tokenId'))}`
  const cursor: unknown = Reflect.get(input, 'cursor')
  const entries: unknown[] = []
  let asked = input
  if (typeof cursor === 'string') {
    const opened = await sealer.unseal(cursor, place)
    if (opened === null)
      throw new HollwareError(
        'invalid_input',
        'The cursor is not valid for this listing.',
        'Pass the nextCursor of the previous answer unchanged, to the same operation, or leave cursor out to start from the first page.',
      )
    asked = { ...input, cursor: opened }
  }
  let answer = Object()
  for (let page = 0; page < 10; page += 1) {
    answer = Object(await call(asked))
    const all: unknown[] = answer.entries
    entries.push(...all.filter((one) => !away(bounds, one)))
    if (answer.nextCursor === null || !away(bounds, all.at(-1))) break
    asked = { ...input, cursor: answer.nextCursor }
  }
  const next: unknown = answer.nextCursor
  return {
    ...answer,
    entries,
    nextCursor: typeof next === 'string' ? await sealer.seal(next, place) : null,
  }
}
