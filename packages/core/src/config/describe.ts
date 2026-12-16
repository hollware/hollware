import type * as z from 'zod'
import { type ContractDescription, describeContract } from '../contracts/index.ts'
import type { siteDescription } from '../operations/schemas.ts'
import { toJsonSchema } from './json-schema.ts'
import type { ResolvedCollection, ResolvedSite } from './types.ts'

/** A site as `describe_site` shows it to agents: the `site` of the operation's output. */
export type SiteDescription = z.output<typeof siteDescription>

const NO_BUILT_IN: readonly ContractDescription[] = []

function layoutsOf(
  layouts: Readonly<Record<string, unknown>>,
): NonNullable<SiteDescription['layouts']> {
  return Object.fromEntries(
    Object.entries(layouts).map(([collection, raw]) => {
      const revision: unknown = Reflect.get(Object(raw), 'revision')
      const named: unknown = Reflect.get(Object(raw), 'default')
      const field: unknown = Reflect.get(Object(raw), 'field')
      return [
        collection,
        {
          revision: typeof revision === 'number' ? revision : 0,
          default: typeof named === 'string' ? named : null,
          field: typeof field === 'string' ? field : null,
        },
      ]
    }),
  )
}

function describeCollection(
  collection: ResolvedCollection,
): SiteDescription['collections'][number] {
  return {
    name: collection.name,
    schema: toJsonSchema(collection.schema),
    routes: { ...collection.routes },
    singleton: collection.singleton,
    translationGroupField: collection.translationGroupField,
    tagsField: collection.tagsField,
    sortByField: collection.sortByField,
    ...(Object.keys(collection.automaticFields).length === 0
      ? {}
      : {
          automaticFields: Object.fromEntries(
            Object.entries(collection.automaticFields).map(([field, { kind }]) => [field, kind]),
          ),
        }),
    components: [...collection.components].map(([name, component]) => ({
      name,
      description: component.description ?? null,
      example: component.example ?? null,
      props: toJsonSchema(component.props),
    })),
    contracts: collection.contracts.map((contract) => describeContract(contract)),
    maxMarkdownBytes: collection.maxMarkdownBytes,
    styleGuide: collection.styleGuide,
    ...(collection.navigation === null
      ? {}
      : {
          navigation: {
            groupBy: collection.navigation.groupBy,
            groups:
              collection.navigation.groups === null ? null : [...collection.navigation.groups],
            orderBy: collection.navigation.orderBy,
          },
        }),
    ...(collection.nesting === null ? {} : { nesting: { maxDepth: collection.nesting.maxDepth } }),
  }
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const inner of Object.values(value)) deepFreeze(inner)
  }
  return value
}

const descriptions = new WeakMap<
  ResolvedSite,
  WeakMap<readonly ContractDescription[], SiteDescription>
>()

/**
 * What an agent reads before it writes: for each collection, the JSON Schema of the frontmatter
 * (draft 2020-12, as the schema accepts it) and of each component's props, the routes, the
 * fields (the translation group, the tags and the sorting field), the contracts and the style
 * guides. `builtInContracts` are described once, for the site, apart from each collection's own.
 *
 * Converting the schemas costs about 1.4 ms for a realistic site, so the description is made once
 * per site and per array of built-in contracts (pass the same array every time), and every call
 * after that returns the same object, which is frozen because it is shared by every request of
 * the isolate. Collections, components and contracts come in the order of the config.
 */
export function describeResolvedSite(
  site: ResolvedSite,
  options: { readonly builtInContracts?: readonly ContractDescription[] } = {},
): SiteDescription {
  const builtIn = options.builtInContracts ?? NO_BUILT_IN
  let bySite = descriptions.get(site)
  if (bySite === undefined) {
    bySite = new WeakMap()
    descriptions.set(site, bySite)
  }
  let description = bySite.get(builtIn)
  if (description === undefined) {
    description = deepFreeze({
      key: site.key,
      locales: [...site.locales],
      defaultLocale: site.defaultLocale,
      localeFallbacks: Object.fromEntries(
        [...site.localeFallbacks].map(([locale, chain]) => [locale, [...chain]]),
      ),
      url: site.url,
      styleGuide: site.styleGuide,
      contracts: builtIn.map((contract) => describeContract(contract)),
      collections: [...site.collections.values()].map((collection) =>
        describeCollection(collection),
      ),
      menus: Object.keys(site.menus),
      ...(Object.keys(site.recipes).length === 0 ? {} : { recipes: Object.keys(site.recipes) }),
      ...(Object.keys(site.layouts).length === 0 ? {} : { layouts: layoutsOf(site.layouts) }),
      ...(Object.keys(site.blocks).length === 0 ? {} : { blocks: Object.keys(site.blocks) }),
    })
    bySite.set(builtIn, description)
  }
  return description
}
