import * as z from 'zod'
import { ConfigError, Problems } from '../config/config-error.ts'
import type { BodyDefinition } from '../config/fields.ts'
import { resolveConfig } from '../config/resolve.ts'
import type {
  BlockPlacement,
  CollectionDefinition,
  ComponentDefinition,
  ResolvedConfig,
  SiteDefinition,
} from '../config/types.ts'
import { keyPath, itemPath } from '../config/values.ts'
import { catalogRule } from '../contracts/catalog.ts'
import type { Contract } from '../contracts/types.ts'
import {
  siteDefinitionData,
  type CollectionDefinitionData,
  type SiteDefinitionData,
} from './definition.ts'
import { describedSchemaOf } from './json-schema.ts'

function isObjectSchema(schema: Readonly<Record<string, unknown>>): boolean {
  return schema['type'] === 'object'
}

function withAutomatic(
  schema: Readonly<Record<string, unknown>>,
  automatic: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const names = Object.keys(automatic)
  if (names.length === 0) return { ...schema }
  const properties = schema['properties']
  const required = schema['required']
  return {
    ...schema,
    ...(typeof properties === 'object' && properties !== null && !Array.isArray(properties)
      ? {
          properties: Object.fromEntries(
            Object.entries(properties).map(([name, property]) => [
              name,
              names.includes(name) && typeof property === 'object' && property !== null
                ? { ...property, readOnly: true }
                : property,
            ]),
          ),
        }
      : {}),
    ...(Array.isArray(required)
      ? { required: required.filter((name) => !names.includes(String(name))) }
      : {}),
  }
}

function bodyOf(body: NonNullable<CollectionDefinitionData['body']>): BodyDefinition {
  return {
    ...(body.split === undefined ? {} : { split: body.split }),
    ...(body.required === undefined ? {} : { required: body.required }),
  }
}

function compileCollection(
  path: string,
  collection: CollectionDefinitionData,
  problems: Problems,
): CollectionDefinition {
  if (!isObjectSchema(collection.schema)) {
    problems.add(
      keyPath(path, 'schema'),
      'the schema of the frontmatter is not of an object',
      'Give a JSON Schema with "type": "object" and the fields under "properties".',
    )
  }
  const components: Record<string, ComponentDefinition> = {}
  for (const [name, component] of Object.entries(collection.components)) {
    components[name] = {
      props: describedSchemaOf(component.props),
      ...(component.description === undefined ? {} : { description: component.description }),
      ...(component.example === undefined ? {} : { example: component.example }),
    }
  }
  const contracts: Contract<unknown>[] = []
  collection.rules.forEach((rule, index) => {
    const at = itemPath(keyPath(path, 'rules'), index)
    const entry = catalogRule(rule.rule)
    if (entry === undefined) {
      problems.add(
        keyPath(at, 'rule'),
        `there is no rule "${rule.rule}" in the catalog`,
        'Use the name of a rule that describe_site lists in its catalog.',
      )
      return
    }
    const params = entry.params.safeParse(rule.params)
    if (!params.success) {
      problems.add(
        keyPath(at, 'params'),
        `the parameters of "${rule.rule}" are not valid: ${z.prettifyError(params.error).replaceAll('\n', ' ')}`,
        'Give the parameters as the catalog describes them for this rule.',
      )
      return
    }
    contracts.push(entry.make(params.data, rule.severity, rule.id))
  })
  return {
    schema: describedSchemaOf(withAutomatic(collection.schema, collection.automaticFields)),
    routes: collection.routes,
    ...(collection.singleton ? { singleton: true } : {}),
    ...(collection.translationGroupField === null
      ? {}
      : { translations: { groupBy: collection.translationGroupField } }),
    ...(collection.tagsField === null ? {} : { tags: collection.tagsField }),
    ...(collection.sortByField === null ? {} : { sortBy: collection.sortByField }),
    ...(Object.keys(collection.automaticFields).length === 0
      ? {}
      : { automatic: collection.automaticFields }),
    components,
    contracts,
    ...(collection.maxMarkdownBytes === null
      ? {}
      : { maxMarkdownBytes: collection.maxMarkdownBytes }),
    ...(collection.styleGuide === null ? {} : { styleGuide: collection.styleGuide }),
    ...(collection.navigation === null ? {} : { navigation: collection.navigation }),
    ...(collection.nesting === null ? {} : { nesting: collection.nesting }),
    ...(collection.body === null ? {} : { body: bodyOf(collection.body) }),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function blockComponent(raw: unknown): {
  readonly collections: readonly unknown[]
  readonly component: ComponentDefinition
} | null {
  if (!isRecord(raw) || !isRecord(raw['props']) || !isRecord(raw['allowedIn'])) return null
  const { revision, description, slots } = raw
  const collections = raw['allowedIn']['collections']
  const block: BlockPlacement = {
    revision: typeof revision === 'number' ? revision : 0,
    topLevel: raw['allowedIn']['topLevel'] === true,
    slots: isRecord(slots) ? (slots as BlockPlacement['slots']) : {},
  }
  return {
    collections: Array.isArray(collections) ? collections : [],
    component: {
      props: describedSchemaOf(raw['props']),
      ...(typeof description === 'string' ? { description } : {}),
      block,
    },
  }
}

function mergeBlocks(
  path: string,
  blocks: Readonly<Record<string, unknown>>,
  collections: Record<string, CollectionDefinition>,
  families: SiteDefinitionData['contentVersions'],
  problems: Problems,
): void {
  for (const [name, raw] of Object.entries(blocks)) {
    const made = blockComponent(raw)
    if (made === null) continue
    const named = made.collections.flatMap((collection) =>
      typeof collection === 'string'
        ? [
            collection,
            ...Object.keys(families[collection]?.versions ?? {}).filter(
              (version) => version !== collection && collections[version] !== undefined,
            ),
          ]
        : [collection],
    )
    for (const collection of named) {
      const into = typeof collection === 'string' ? collections[collection] : undefined
      if (into === undefined) {
        problems.add(
          keyPath(keyPath(path, name), 'allowedIn'),
          `names ${JSON.stringify(collection)}, which is no collection of the site`,
          'Name collections of the site in allowedIn.collections.',
        )
        continue
      }
      if (into.components?.[name] !== undefined) {
        problems.add(
          keyPath(path, name),
          `is the name of a component of the collection ${String(collection)}`,
          'Give the block type another name.',
        )
        continue
      }
      collections[String(collection)] = {
        ...into,
        components: { ...into.components, [name]: made.component },
      }
    }
  }
}

function compileSite(path: string, site: SiteDefinitionData, problems: Problems): SiteDefinition {
  const collections: Record<string, CollectionDefinition> = {}
  for (const [name, collection] of Object.entries(site.collections)) {
    collections[name] = compileCollection(
      keyPath(keyPath(path, 'collections'), name),
      collection,
      problems,
    )
  }
  if (site.blocks !== undefined) {
    mergeBlocks(keyPath(path, 'blocks'), site.blocks, collections, site.contentVersions, problems)
  }
  const [first, ...rest] = site.locales
  return {
    locales: [first ?? '', ...rest],
    defaultLocale: site.defaultLocale,
    ...(site.localeFallbacks === undefined ? {} : { localeFallbacks: site.localeFallbacks }),
    collections,
    ...(site.url === null ? {} : { url: site.url }),
    ...(site.styleGuide === null ? {} : { styleGuide: site.styleGuide }),
    cors: { origins: site.cors.origins },
    events: {
      webhooks: site.events.webhooks.map((webhook) => ({
        name: webhook.name,
        url: webhook.url,
        ...(webhook.secret === undefined ? {} : { secret: webhook.secret }),
      })),
      ...(site.events.indexNow === null ? {} : { indexNow: site.events.indexNow }),
    },
    audit: site.audit,
    backups: site.backups,
    media: site.media,
    access: site.access,
    agents: site.agents.map((agent) => ({
      name: agent.name,
      member: agent.member,
      events: agent.events,
      delivery:
        agent.delivery.kind === 'binding'
          ? { kind: 'binding' as const, binding: agent.delivery.binding }
          : {
              kind: 'webhook' as const,
              url: agent.delivery.url,
              ...(agent.delivery.secret === undefined ? {} : { secret: agent.delivery.secret }),
            },
      ...(agent.scopes === undefined ? {} : { scopes: agent.scopes }),
      required: agent.required,
    })),
    review: site.review,
    contentVersions: site.contentVersions,
    ...(site.menus === undefined ? {} : { menus: site.menus }),
    ...(site.recipes === undefined ? {} : { recipes: site.recipes }),
    ...(site.layouts === undefined ? {} : { layouts: site.layouts }),
    ...(site.blocks === undefined ? {} : { blocks: site.blocks }),
  }
}

/** The definitions of the sites, read from D1 as JSON, checked and resolved. */
export function compileSites(definitions: Readonly<Record<string, unknown>>): ResolvedConfig {
  const problems = new Problems()
  const sites: Record<string, SiteDefinition> = {}
  for (const [key, raw] of Object.entries(definitions)) {
    const path = keyPath('sites', key)
    const parsed = siteDefinitionData.safeParse(raw)
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        problems.add(
          [path, ...issue.path.map(String)].join('.'),
          issue.message.replace(/\.$/, ''),
          'Write the definition as describe_site shows one.',
        )
      }
      continue
    }
    sites[key] = compileSite(path, parsed.data, problems)
  }
  if (problems.list.length > 0) throw new ConfigError(problems.list)
  if (Object.keys(sites).length === 0) {
    return {
      sites: new Map(),
      auth: { dynamicClientRegistration: false, passkeys: true, providers: [], decideWith: null },
      admin: { favicon: null, path: '/admin' },
    }
  }
  return resolveConfig({ sites })
}
