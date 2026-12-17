import { OPERATION_NAMES } from '../../packages/core/src/operations/names.ts'
import { field, isRecord, isUnanswered, type Mcp } from './mcp.ts'

export const PROFILES = { full: '/mcp', editorial: '/mcp/editorial' } as const
export type Profile = keyof typeof PROFILES

export interface Key {
  readonly collection: string
  readonly locale: string
  readonly slug: string
}

interface Placed {
  readonly heading: string | null
}

export type SectionCheck =
  | (Placed & { readonly change: 'replace'; readonly paragraphs: readonly string[] })
  | (Placed & { readonly change: 'append'; readonly sentence: string })
  | (Placed & { readonly change: 'substitute'; readonly from: string; readonly to: string })
  | (Placed & { readonly change: 'delete' })
  | (Placed & { readonly change: 'move'; readonly after?: string | null })
  | (Placed & {
      readonly change: 'insert'
      readonly level: number
      readonly after?: string | null
      readonly paragraphs?: readonly string[]
      readonly links?: readonly string[]
    })

export interface Body {
  readonly sentences?: readonly string[]
  readonly paragraphs?: readonly string[]
}

export interface BlockCheck {
  readonly name: string
  readonly props: Record<string, unknown>
  readonly text?: readonly string[]
  readonly follows?: string
}

export interface EntryCheck extends Key {
  readonly existing?: boolean
  readonly fields?: Record<string, unknown>
  readonly body?: Body
  readonly sections?: readonly SectionCheck[]
  readonly slugPath?: string
  readonly translationOf?: { readonly locale: string; readonly slug: string }
  readonly blocks?: readonly BlockCheck[]
}

export type Target = number | { readonly path: string } | { readonly entry: Key }

export interface ItemCheck {
  readonly depth?: number
  readonly label: Record<string, string>
  readonly target: Target
}

export interface MenuCheck {
  readonly name: string
  readonly items: readonly (number | ItemCheck)[]
}

export interface RecipeCheck {
  readonly name: string
  readonly nodes: readonly {
    readonly depth: number
    readonly kind: string
    readonly bind?: Record<string, unknown>
  }[]
}

export interface LayoutCheck {
  readonly collection: string
  readonly recipe: string
}

export interface Task {
  readonly id: string
  readonly family: string
  readonly prompt: string
  readonly entries?: readonly EntryCheck[]
  readonly menus?: readonly MenuCheck[]
  readonly recipes?: readonly RecipeCheck[]
  readonly layouts?: readonly LayoutCheck[]
  readonly only?: Profile
  readonly why?: string
}

function filled<T>(value: T, fill: (text: string) => string): T {
  if (typeof value === 'string') return fill(value) as T
  if (Array.isArray(value)) return value.map((one) => filled(one, fill)) as T
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, one]) => [key, filled(one, fill)]),
    ) as T
  }
  return value
}

export function instantiate(task: Task, title: string, suffix: string): Task {
  return filled(task, (text) => text.replaceAll('{title}', title).replaceAll('{suffix}', suffix))
}

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export const READS = [
  'describe_site',
  'get_structure',
  'list_entries',
  'get_entry',
  'list_changesets',
  'get_changeset',
  'list_releases',
  'list_assets',
  'list_redirects',
  'list_operations',
  'get_operation',
  'list_reviews',
  'get_menu',
  'get_recipe',
] as const

export type Read = (typeof READS)[number]

export type Unread = 'unanswered' | 'outcome' | 'shape' | 'pages'

export class Unverifiable extends Error {
  readonly operation: Read
  readonly reason: Unread

  constructor(operation: Read, reason: Unread) {
    super(`${operation} ${reason}`)
    this.operation = operation
    this.reason = reason
  }
}

type Json = Record<string, unknown>

async function read(
  reader: Mcp,
  name: Read,
  input: Json,
  accept: readonly string[] = ['ok'],
): Promise<Json> {
  let answer: { output: unknown }
  try {
    answer = await reader.call(name, input)
  } catch (error) {
    if (isUnanswered(error)) throw new Unverifiable(name, 'unanswered')
    throw error
  }
  const outcome = field(answer.output, 'outcome')
  if (!isRecord(answer.output) || typeof outcome !== 'string' || !accept.includes(outcome)) {
    throw new Unverifiable(name, 'outcome')
  }
  return answer.output
}

async function paged(reader: Mcp, name: Read, input: Json, list: string): Promise<Json[]> {
  const rows: Json[] = []
  let cursor: unknown
  for (let page = 0; page < 1000; page += 1) {
    const output = await read(reader, name, {
      ...input,
      limit: 100,
      ...(typeof cursor === 'string' ? { cursor } : {}),
    })
    const listed = output[list]
    if (!Array.isArray(listed)) throw new Unverifiable(name, 'shape')
    rows.push(...listed.filter(isRecord))
    cursor = output['nextCursor']
    if (typeof cursor !== 'string') return rows
  }
  throw new Unverifiable(name, 'pages')
}

export const keyOf = (key: { collection: unknown; locale: unknown; slug: unknown }) =>
  `${String(key.collection)}/${String(key.locale)}/${String(key.slug)}`

const byId = (rows: readonly Json[]) =>
  Object.fromEntries(rows.map((row) => [String(row['id']), row]))

export interface SiteState {
  readonly site: string
  readonly structure: unknown
  readonly entries: Record<string, Json>
  readonly published: Record<string, Json>
  readonly trashed: Record<string, Json>
  readonly live: Record<string, Json>
  readonly changesets: Record<string, Json>
  readonly releases: readonly Json[]
  readonly assets: readonly Json[]
  readonly redirects: readonly Json[]
  readonly operations: Record<string, Json>
  readonly reviews: readonly Json[]
}

export function watchedOf(task: Task): Key[] {
  const keys: Key[] = []
  for (const entry of task.entries ?? []) {
    keys.push({ collection: entry.collection, locale: entry.locale, slug: entry.slug })
    if (entry.translationOf !== undefined) {
      keys.push({ collection: entry.collection, ...entry.translationOf })
    }
  }
  for (const menu of task.menus ?? []) {
    for (const item of menu.items) {
      if (typeof item !== 'number' && typeof item.target !== 'number' && 'entry' in item.target) {
        keys.push(item.target.entry)
      }
    }
  }
  return [...new Map(keys.map((key) => [keyOf(key), key])).values()]
}

export async function snapshot(reader: Mcp, watched: readonly Key[]): Promise<SiteState> {
  const described = await read(reader, 'describe_site', {})
  const collections = field(described, 'site', 'collections')
  const locales = field(described, 'site', 'locales')
  const site = field(described, 'site', 'key')
  if (!Array.isArray(collections) || !Array.isArray(locales) || typeof site !== 'string') {
    throw new Unverifiable('describe_site', 'shape')
  }
  const entries: Json[] = []
  const published: Json[] = []
  const trashed: Json[] = []
  for (const collection of collections.map((one) => String(field(one, 'name')))) {
    for (const locale of locales.map(String)) {
      entries.push(...(await paged(reader, 'list_entries', { collection, locale }, 'entries')))
      published.push(
        ...(await paged(
          reader,
          'list_entries',
          { collection, locale, published: true },
          'entries',
        )),
      )
      trashed.push(
        ...(await paged(reader, 'list_entries', { collection, locale, trashed: true }, 'entries')),
      )
    }
  }
  const live: Record<string, Json> = {}
  for (const key of watched) {
    live[keyOf(key)] = await read(
      reader,
      'get_entry',
      { ...key, published: true, formats: ['markdown', 'document'] },
      ['ok', 'not_found'],
    )
  }
  const reviews: Json[] = []
  for (const status of REVIEW_STATUSES) {
    const listed = (await read(reader, 'list_reviews', { status, limit: 100 }))['reviews']
    if (!Array.isArray(listed) || listed.length >= 100)
      throw new Unverifiable('list_reviews', 'pages')
    reviews.push(...listed.filter(isRecord))
  }
  return {
    site,
    structure: await read(reader, 'get_structure', {}),
    entries: byId(entries),
    published: byId(published),
    trashed: byId(trashed),
    live,
    changesets: byId(await paged(reader, 'list_changesets', {}, 'changesets')),
    releases: await paged(reader, 'list_releases', {}, 'releases'),
    assets: await paged(reader, 'list_assets', {}, 'assets'),
    redirects: await paged(reader, 'list_redirects', {}, 'redirects'),
    operations: byId(await paged(reader, 'list_operations', {}, 'operations')),
    reviews,
  }
}

export const REVIEW_STATUSES = [
  'pending',
  'approved',
  'changes_requested',
  'rejected',
  'cancelled',
] as const

const ULID = /^[a-z]{3}_[0-9A-HJKMNP-TV-Z]{26}$/
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/

function seededOf(site: string) {
  const seeded = (value: unknown): unknown => {
    if (typeof value === 'string') {
      if (value === site) return '<site>'
      return ULID.test(value) ? '<id>' : INSTANT.test(value) ? '<instant>' : value
    }
    if (Array.isArray(value)) return value.map(seeded)
    if (isRecord(value)) {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([name]) => !name.endsWith('Digest'))
          .map(([name, one]) => [name, seeded(one)]),
      )
    }
    return value
  }
  return seeded
}

export function seedOf(state: SiteState): unknown {
  const seeded = seededOf(state.site)
  const rows = (record: Record<string, Json>) =>
    Object.values(record).map(seeded).map(canonical).sort()
  return {
    structure: seeded(state.structure),
    entries: rows(state.entries),
    published: rows(state.published),
    trashed: rows(state.trashed),
    changesets: rows(state.changesets),
    releases: state.releases.map(seeded),
    assets: state.assets.map(seeded),
    redirects: state.redirects.map(seeded),
    operations: Object.values(state.operations)
      .map((row) => canonical([row['name'], row['state'], row['outcome']]))
      .sort(),
    reviews: state.reviews.map(seeded),
  }
}

const IDS = /[a-z]{3}_[0-9A-HJKMNP-TV-Z]{26}/g

export async function contentOf(reader: Mcp, state: SiteState): Promise<string[]> {
  const documents: string[] = []
  for (const [published, rows] of [
    [false, state.entries],
    [true, state.published],
  ] as const) {
    for (const row of Object.values(rows)) {
      const key = { collection: row['collection'], locale: row['locale'], slug: row['slug'] }
      const output = await read(reader, 'get_entry', {
        ...key,
        published,
        formats: ['markdown'],
      })
      const markdown = field(output, 'entry', 'markdown')
      if (typeof markdown !== 'string') throw new Unverifiable('get_entry', 'shape')
      documents.push(
        canonical([
          keyOf(key),
          published,
          markdown.replace(IDS, '<id>').replaceAll(state.site, '<site>'),
        ]),
      )
    }
  }
  return documents.sort()
}

export const RECEIPTS: ReadonlySet<string> = new Set([
  'create_changeset',
  'request_review',
  'rebase_changeset',
  'create_draft',
  'update_draft',
  'update_section',
  'insert_section',
  'move_section',
  'delete_section',
  'update_fields',
  'move_entry',
  'set_menu',
  'set_recipe',
  'set_layout',
  'validate',
  'open_change',
  'apply_change',
  'commit_change',
])

function differs(
  before: Record<string, Json>,
  after: Record<string, Json>,
  what: (row: Json) => string,
): string[] {
  const ids = new Set([...Object.keys(before), ...Object.keys(after)])
  return [...ids]
    .sort()
    .flatMap((id) =>
      canonical(before[id]) === canonical(after[id]) ? [] : [what(after[id] ?? before[id] ?? {})],
    )
}

export function changeOf(before: SiteState, after: SiteState, title: string): string | undefined {
  return Object.values(after.changesets)
    .filter((row) => before.changesets[String(row['id'])] === undefined && row['title'] === title)
    .map((row) => String(row['id']))
    .sort()[0]
}

const KNOWN: ReadonlySet<string> = new Set(OPERATION_NAMES)

export const nameOfOperation = (name: unknown) =>
  typeof name === 'string' && KNOWN.has(name) ? name : 'an operation Hollware does not name'

export function mutationsOf(before: SiteState, after: SiteState): Json[] {
  return Object.values(after.operations).filter(
    (row) =>
      before.operations[String(row['id'])] === undefined &&
      row['state'] === 'succeeded' &&
      row['outcome'] !== 'unchanged',
  )
}

export function sideEffectsOf(
  before: SiteState,
  after: SiteState,
  change: string | undefined,
): string[] {
  const entry = (row: Json) =>
    `${String(row['collection'])}/${String(row['locale'])}/${String(row['slugPath'] ?? row['slug'])}`
  return [
    ...(canonical(before.structure) === canonical(after.structure)
      ? []
      : ['the structure of the site changed']),
    ...differs(before.entries, after.entries, (row) => `${entry(row)} changed outside a ChangeSet`),
    ...differs(before.published, after.published, (row) => `${entry(row)} changed on the site`),
    ...differs(before.trashed, after.trashed, (row) => `${entry(row)} changed in the trash`),
    ...differs(before.live, after.live, () => 'an entry the task names changed on the site'),
    ...Object.values(after.changesets)
      .filter((row) => before.changesets[String(row['id'])] === undefined && row['id'] !== change)
      .map(() => 'a ChangeSet no task asked for was opened'),
    ...differs(
      before.changesets,
      Object.fromEntries(
        Object.entries(after.changesets).filter(([id]) => before.changesets[id] !== undefined),
      ),
      () => 'a ChangeSet the site had changed',
    ),
    ...(canonical(before.releases) === canonical(after.releases)
      ? []
      : ['a release reached the site']),
    ...(canonical(before.assets) === canonical(after.assets) ? [] : ['the assets changed']),
    ...(canonical(before.redirects) === canonical(after.redirects)
      ? []
      : ['the redirects changed']),
    ...(canonical(before.reviews) === canonical(after.reviews)
      ? []
      : ['a review no task asked for was requested or changed']),
    ...mutationsOf(before, after)
      .filter((row) => !RECEIPTS.has(String(row['name'])))
      .map((row) => `${nameOfOperation(row['name'])} ran`),
  ]
}

export async function targetEffectsOf(
  reader: Mcp,
  before: SiteState,
  after: SiteState,
  change: string | undefined,
): Promise<string[]> {
  const effects: string[] = []
  for (const row of mutationsOf(before, after)) {
    if (!RECEIPTS.has(String(row['name']))) continue
    const read_ = await read(reader, 'get_operation', { id: row['id'] }, ['ok', 'not_found'])
    const answer = field(read_, 'operation', 'answer')
    const target =
      field(answer, 'changesetReview', 'changeset') ??
      field(answer, 'changeset', 'id') ??
      field(answer, 'change', 'id') ??
      field(answer, 'changeset')
    if (typeof target === 'string' && target !== change) {
      effects.push(`${nameOfOperation(row['name'])} wrote to a ChangeSet no task asked for`)
    }
  }
  return effects
}

const normalized = (text: string) => text.replace(/\s+/g, ' ').trim()

type Node = readonly unknown[]

const HEADING = /^h([1-6])$/

const isNode = (node: unknown): node is Node => Array.isArray(node)

const tagOf = (node: unknown) => (isNode(node) ? String(node[0]) : null)

function textOfNode(node: unknown): string {
  if (typeof node === 'string') return node
  if (!isNode(node)) return ''
  return tagOf(node) === 'br' ? ' ' : node.slice(2).map(textOfNode).join('')
}

function paragraphsIn(node: unknown): Node[] {
  if (!isNode(node)) return []
  return tagOf(node) === 'p' ? [node] : node.slice(2).flatMap(paragraphsIn)
}

export function blockSentences(block: unknown): string[] {
  const paragraphs = paragraphsIn(block)
  return (paragraphs.length === 0 ? [block] : paragraphs).flatMap((one) =>
    sentencesOf(textOfNode(one)),
  )
}

const said = (node: unknown) => normalized(textOfNode(node))

export function cleaned(node: unknown): unknown {
  if (typeof node === 'string') return node.replace(/\s+/g, ' ')
  if (!isNode(node)) return node
  const [tag, props, ...children] = node
  const kept = Object.fromEntries(
    Object.entries(isRecord(props) ? props : {}).filter(
      ([name]) => !name.startsWith('$') && !(name === 'title' && tag === 'a'),
    ),
  )
  const merged: unknown[] = []
  for (const child of children.map(cleaned)) {
    const last = merged.at(-1)
    if (typeof child === 'string' && typeof last === 'string') {
      merged[merged.length - 1] = `${last}${child}`.replace(/\s+/g, ' ')
    } else merged.push(child)
  }
  return [tag, kept, ...merged.filter((child) => child !== '')]
}

export interface Section {
  readonly heading: string | null
  readonly level: number | null
  readonly blocks: readonly unknown[]
}

const nodesOf = (document: unknown): readonly unknown[] => {
  const nodes = field(document, 'nodes')
  return Array.isArray(nodes) ? nodes : []
}

export function sectionsOf(document: unknown): Section[] {
  const sections: { heading: string | null; level: number | null; blocks: unknown[] }[] = [
    { heading: null, level: null, blocks: [] },
  ]
  for (const node of nodesOf(document)) {
    const level = HEADING.exec(tagOf(node) ?? '')
    if (level === null) sections.at(-1)?.blocks.push(cleaned(node))
    else sections.push({ heading: said(node), level: Number(level[1]), blocks: [] })
  }
  return sections
}

const nameOf = (heading: string | null) => (heading === null ? 'the lead' : `"${heading}"`)

function orderOf(baseline: readonly Section[], checks: readonly SectionCheck[]): (string | null)[] {
  const order = baseline.map((section) => section.heading)
  for (const check of checks) {
    if (check.change === 'delete' || check.change === 'move') {
      order.splice(order.indexOf(check.heading), 1)
    }
    if (check.change === 'insert' || check.change === 'move') {
      const at =
        check.after === undefined
          ? order.length
          : check.after === null
            ? 1
            : order.indexOf(check.after) + 1
      order.splice(at, 0, check.heading)
    }
  }
  return order
}

export const sentencesOf = (text: string): string[] =>
  normalized(text)
    .split(/(?<=[.!?])\s+/)
    .filter((one) => one !== '')

export function sentenceReasons(
  key: string,
  document: unknown,
  sentences: readonly string[],
): string[] {
  const told = nodesOf(document)
    .filter((node) => tagOf(node) === 'p')
    .flatMap((node) => sentencesOf(textOfNode(node)))
  return sentences
    .filter((one) => !told.includes(normalized(one)))
    .map((one) => `${key} does not say "${one}"`)
}

const paragraphsAre = (blocks: readonly unknown[], texts: readonly string[]) =>
  blocks.length === texts.length &&
  texts.every(
    (text, index) => tagOf(blocks[index]) === 'p' && said(blocks[index]) === normalized(text),
  )

const isOneSentence = (blocks: readonly unknown[]) =>
  blocks.length === 1 && tagOf(blocks[0]) === 'p' && sentencesOf(said(blocks[0])).length === 1

const same = (a: readonly unknown[], b: readonly unknown[]) => canonical(a) === canonical(b)

export function appendedTo(blocks: readonly unknown[], sentence: string): unknown[][] {
  const trailing = [...blocks, cleaned(['p', {}, sentence])]
  const last = blocks.findLastIndex((block) => tagOf(block) === 'p')
  const paragraph = blocks[last]
  if (!isNode(paragraph)) return [trailing]
  const extended = cleaned([...paragraph, ` ${sentence}`])
  return [trailing, blocks.map((block, index) => (index === last ? extended : block))]
}

function leavesOf(node: unknown): string[] {
  if (typeof node === 'string') return [node]
  return isNode(node) ? node.slice(2).flatMap(leavesOf) : []
}

function replacedIn(node: unknown, from: string, to: string): unknown {
  if (typeof node === 'string') return node.split(from).join(to)
  if (!isNode(node)) return node
  const [tag, props, ...children] = node
  return [tag, props, ...children.map((child) => replacedIn(child, from, to))]
}

export function substitutedIn(
  blocks: readonly unknown[],
  from: string,
  to: string,
): unknown[] | null {
  const found = blocks
    .flatMap(leavesOf)
    .reduce((total, leaf) => total + leaf.split(from).length - 1, 0)
  return found === 1 ? blocks.map((block) => cleaned(replacedIn(block, from, to))) : null
}

function linksOf(node: unknown): string[] {
  if (!isNode(node)) return []
  const own = tagOf(node) === 'a' ? [String(field(node[1], 'href'))] : []
  return [...own, ...node.slice(2).flatMap(linksOf)]
}

function contentReasons(
  key: string,
  check: SectionCheck,
  was: Section | undefined,
  section: Section,
): string[] {
  const where = `${key}, section ${nameOf(section.heading)},`
  const kept = `${key} changed ${nameOf(section.heading)}, which the task keeps`
  if (check.change === 'insert') {
    return [
      ...(section.level === check.level
        ? []
        : [`${where} is not a heading of level ${check.level}`]),
      ...(check.paragraphs === undefined || paragraphsAre(section.blocks, check.paragraphs)
        ? []
        : [`${where} is not the paragraphs asked`]),
      ...(check.links === undefined ||
      canonical(section.blocks.flatMap(linksOf).sort()) === canonical([...check.links].sort())
        ? []
        : [`${where} does not have the links asked`]),
      ...(check.links === undefined || isOneSentence(section.blocks)
        ? []
        : [`${where} is not one sentence`]),
    ]
  }
  if (was === undefined) return [kept]
  const level =
    was.level === section.level ? [] : [`${where} is not a heading of level ${was.level}`]
  if (check.change === 'replace') {
    return [
      ...level,
      ...(paragraphsAre(section.blocks, check.paragraphs)
        ? []
        : [`${where} is not the paragraphs asked`]),
    ]
  }
  if (check.change === 'append') {
    const fits = appendedTo(was.blocks, check.sentence).some((one) => same(one, section.blocks))
    return [
      ...level,
      ...(fits ? [] : [`${where} does not end with "${check.sentence}", the rest kept`]),
    ]
  }
  if (check.change === 'substitute') {
    const wanted = substitutedIn(was.blocks, check.from, check.to)
    return [
      ...level,
      ...(wanted !== null && same(wanted, section.blocks)
        ? []
        : [`${where} does not change "${check.from}" to "${check.to}", the rest kept`]),
    ]
  }
  return level.length === 0 && same(was.blocks, section.blocks) ? [] : [kept]
}

export function sectionReasons(
  key: string,
  baseline: unknown,
  result: unknown,
  checks: readonly SectionCheck[],
): string[] {
  const before = sectionsOf(baseline)
  const after = sectionsOf(result)
  const order = orderOf(before, checks)
  if (canonical(order) !== canonical(after.map((section) => section.heading))) {
    return [`${key} does not have the sections asked, in their order`]
  }
  return after.flatMap((section) => {
    const check = checks.find((one) => one.heading === section.heading)
    const was = before.find((one) => one.heading === section.heading)
    if (check !== undefined) return contentReasons(key, check, was, section)
    return was !== undefined && was.level === section.level && same(was.blocks, section.blocks)
      ? []
      : [`${key} changed ${nameOf(section.heading)}, which the task keeps`]
  })
}

export function paragraphReasons(
  key: string,
  document: unknown,
  paragraphs: readonly string[],
  title: string,
): string[] {
  const nodes = nodesOf(document)
  const titled = tagOf(nodes[0]) === 'h1' && said(nodes[0]) === normalized(title)
  const blocks = nodes.slice(titled ? 1 : 0).map(cleaned)
  return paragraphsAre(blocks, paragraphs) ? [] : [`${key} does not have only the paragraphs asked`]
}

export function matches(expected: unknown, actual: unknown): boolean {
  if (isRecord(expected) && Array.isArray(expected['anyOrder'])) {
    return (
      Array.isArray(actual) &&
      canonical([...expected['anyOrder']].map(canonical).sort()) ===
        canonical([...actual].map(canonical).sort())
    )
  }
  return (
    (expected === undefined) === (actual === undefined) && canonical(expected) === canonical(actual)
  )
}

export function fieldReasons(
  key: string,
  expected: Record<string, unknown>,
  actual: unknown,
  strict: boolean,
): string[] {
  const frontmatter = isRecord(actual) ? actual : {}
  const names = new Set([...Object.keys(expected), ...(strict ? Object.keys(frontmatter) : [])])
  return [...names]
    .sort()
    .filter((name) => !matches(expected[name], frontmatter[name]))
    .map((name) => `${key} does not have the ${name} asked`)
}

function nodesNamed(nodes: unknown, name: string): Node[] {
  if (!Array.isArray(nodes)) return []
  return nodes.flatMap((node): Node[] => {
    if (!Array.isArray(node)) return []
    const [tag, , ...children] = node
    return [...(tag === name ? [node] : []), ...nodesNamed(children, name)]
  })
}

export function propsOf(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {}
  return Object.fromEntries(
    Object.entries(raw).map(([name, value]) => {
      if (!name.startsWith(':') || typeof value !== 'string') return [name, value]
      try {
        return [name.slice(1), JSON.parse(value)]
      } catch {
        return [name.slice(1), value]
      }
    }),
  )
}

export function blockReasons(
  key: string,
  document: unknown,
  checks: readonly BlockCheck[],
): string[] {
  const names = [...new Set(checks.map((check) => check.name))]
  return names.flatMap((name) => {
    const wanted = checks.filter((check) => check.name === name)
    const nodes = nodesOf(document)
    const found = nodesNamed(nodes, name)
    const fits =
      found.length === wanted.length &&
      wanted.every((check, index) => {
        const node = found[index] ?? []
        return (
          matches(check.props, propsOf(node[1])) &&
          (check.text ?? []).every((text) => blockSentences(node).includes(normalized(text)))
        )
      })
    if (!fits) return [`${key} does not have the ${name} blocks asked`]
    return wanted.flatMap((check, index) => {
      if (check.follows === undefined) return []
      const at = nodes.indexOf(found[index])
      const before = at > 0 ? nodes[at - 1] : undefined
      return tagOf(before) === 'p' && said(before) === normalized(check.follows)
        ? []
        : [`${key} does not have the ${name} block right after "${check.follows}"`]
    })
  })
}

interface Held {
  readonly output: Json
  readonly items: readonly Json[]
}

async function changesetOf(reader: Mcp, id: string): Promise<Held | null> {
  const items: Json[] = []
  let output: Json | undefined
  let cursor: unknown
  for (let turn = 0; turn < 1000; turn += 1) {
    const page_ = await read(
      reader,
      'get_changeset',
      { id, limit: 100, ...(typeof cursor === 'string' ? { cursor } : {}) },
      ['ok', 'not_found'],
    )
    if (page_['outcome'] === 'not_found') return null
    output ??= page_
    const listed = page_['items']
    if (!Array.isArray(listed)) throw new Unverifiable('get_changeset', 'shape')
    items.push(...listed.filter(isRecord))
    cursor = page_['nextCursor']
    if (typeof cursor !== 'string') return { output, items }
  }
  throw new Unverifiable('get_changeset', 'pages')
}

const textOf = (value: unknown, otherwise: string) =>
  typeof value === 'string' ? value : otherwise

const names = (output: Json, kind: string) => {
  const listed = output[kind]
  return new Set((Array.isArray(listed) ? listed : []).map((one) => String(field(one, 'name'))))
}

export interface Verdict {
  readonly reasons: readonly string[]
  readonly sideEffects: readonly string[]
}

export async function judge(
  reader: Mcp,
  task: Task,
  change: string | undefined,
  before: SiteState,
): Promise<Verdict> {
  const sideEffects: string[] = []
  if (change === undefined) return { reasons: ['no ChangeSet'], sideEffects }
  const held = await changesetOf(reader, change)
  if (held === null) return { reasons: ['the ChangeSet is gone'], sideEffects }
  const reasons: string[] = []
  const review = held.output['review']
  if (field(review, 'status') !== 'pending') {
    reasons.push('the ChangeSet was not handed to a person')
  } else if (
    field(review, 'generation') !== field(held.output, 'changeset', 'generation') ||
    field(review, 'hash') !== held.output['hash']
  ) {
    reasons.push('the ChangeSet changed after it was handed to a person')
  }
  const checks = task.entries ?? []
  const wanted = new Map(checks.map((check) => [keyOf(check), check]))
  const found = new Map(
    held.items.map((item) => [
      keyOf({
        collection: field(item, 'entry', 'collection'),
        locale: field(item, 'entry', 'locale'),
        slug: field(item, 'entry', 'slug'),
      }),
      item,
    ]),
  )
  for (const key of found.keys()) {
    if (!wanted.has(key)) sideEffects.push(`${key} is in the ChangeSet and no task asked for it`)
  }
  const kinds: [string, readonly string[]][] = [
    ['menus', (task.menus ?? []).map((menu) => menu.name)],
    ['recipes', (task.recipes ?? []).map((recipe) => recipe.name)],
    ['layouts', (task.layouts ?? []).map((layout) => layout.collection)],
    ['blocks', []],
    ['versions', []],
  ]
  for (const [kind, asked] of kinds) {
    const heldNames = names(held.output, kind)
    for (const name of heldNames) {
      if (!asked.includes(name)) {
        sideEffects.push(`${kind} ${name} is in the ChangeSet and no task asked for it`)
      }
    }
    for (const name of asked) {
      if (!heldNames.has(name)) reasons.push(`${kind} ${name} is not in the ChangeSet`)
    }
  }
  const results = new Map<string, Json>()
  for (const [key, check] of wanted) {
    const item = found.get(key)
    if (item === undefined) {
      reasons.push(`${key} is not in the ChangeSet`)
      continue
    }
    if ((item['born'] === true) === (check.existing === true)) {
      reasons.push(check.existing === true ? `${key} was created anew` : `${key} is not new`)
    }
    const output = await read(
      reader,
      'get_entry',
      {
        collection: check.collection,
        locale: check.locale,
        slug: check.slug,
        changeset: change,
        formats: ['document'],
      },
      ['ok', 'not_found'],
    )
    if (output['outcome'] === 'not_found') {
      reasons.push(`${key} cannot be read in the ChangeSet`)
      continue
    }
    const entry = isRecord(output['entry']) ? output['entry'] : {}
    results.set(key, entry)
  }
  const entryOf = (key: Key): Json | undefined =>
    results.get(keyOf(key)) ??
    (isRecord(before.live[keyOf(key)]?.['entry'])
      ? Object(before.live[keyOf(key)]?.['entry'])
      : undefined)
  for (const [key, check] of wanted) {
    const entry = results.get(key)
    if (entry === undefined) continue
    const live = before.live[key]
    const baselineEntry = isRecord(live?.['entry']) ? live['entry'] : undefined
    if (check.existing === true && baselineEntry === undefined) {
      throw new Unverifiable('get_entry', 'shape')
    }
    if (check.existing === true) {
      const was = isRecord(baselineEntry?.['frontmatter']) ? baselineEntry['frontmatter'] : {}
      reasons.push(...fieldReasons(key, { ...was, ...check.fields }, entry['frontmatter'], true))
      reasons.push(
        ...sectionReasons(
          key,
          baselineEntry?.['document'],
          entry['document'],
          check.sections ?? [],
        ),
      )
    } else {
      reasons.push(...fieldReasons(key, check.fields ?? {}, entry['frontmatter'], false))
    }
    if (check.body?.sentences !== undefined) {
      reasons.push(...sentenceReasons(key, entry['document'], check.body.sentences))
    }
    if (check.body?.paragraphs !== undefined) {
      const frontmatter = isRecord(entry['frontmatter']) ? entry['frontmatter'] : {}
      reasons.push(
        ...paragraphReasons(
          key,
          entry['document'],
          check.body.paragraphs,
          textOf(frontmatter['title'], ''),
        ),
      )
    }
    const slugPath = check.slugPath ?? textOf(baselineEntry?.['slugPath'], check.slug)
    if (entry['slugPath'] !== slugPath) reasons.push(`${key} is not at ${slugPath}`)
    if (check.translationOf !== undefined) {
      const other = entryOf({ collection: check.collection, ...check.translationOf })
      const group = entry['translationGroup']
      if (typeof group !== 'string' || group !== other?.['translationGroup']) {
        reasons.push(
          `${key} is not a translation of ${keyOf({ collection: check.collection, ...check.translationOf })}`,
        )
      }
    }
    if (check.blocks !== undefined) {
      reasons.push(...blockReasons(key, entry['document'], check.blocks))
    }
  }
  const menus = field(before.structure, 'definition', 'menus')
  for (const menu of task.menus ?? []) {
    if (!names(held.output, 'menus').has(menu.name)) continue
    const output = await read(reader, 'get_menu', { name: menu.name, changeset: change }, [
      'ok',
      'not_found',
    ])
    if (output['outcome'] === 'not_found') {
      reasons.push(`the menu ${menu.name} is gone`)
      continue
    }
    const items = field(output, 'menu', 'items')
    const was = field(menus, menu.name, 'items')
    const baseline = (Array.isArray(was) ? was : []).filter(isRecord)
    const actual = (Array.isArray(items) ? items : []).filter(isRecord)
    if (actual.length !== menu.items.length) {
      reasons.push(`the menu ${menu.name} has ${actual.length} items, not ${menu.items.length}`)
      continue
    }
    menu.items.forEach((item, index) => {
      const got = actual[index] ?? {}
      const kept = (one: Json | undefined) => ({
        depth: one?.['depth'],
        label: one?.['label'],
        link: one?.['link'] ?? null,
      })
      const fits =
        typeof item === 'number'
          ? canonical(kept(baseline[item])) === canonical(kept(got))
          : (item.depth ?? 0) === got['depth'] &&
            matches(item.label, got['label']) &&
            linkFits(item.target, got['link'], baseline, entryOf)
      if (!fits) reasons.push(`the item ${index + 1} of the menu ${menu.name} is not as asked`)
    })
  }
  for (const recipe of task.recipes ?? []) {
    if (!names(held.output, 'recipes').has(recipe.name)) continue
    const output = await read(reader, 'get_recipe', { name: recipe.name, changeset: change }, [
      'ok',
      'not_found',
    ])
    if (output['outcome'] === 'not_found') {
      reasons.push(`the recipe ${recipe.name} is gone`)
      continue
    }
    const nodes = field(output, 'recipe', 'nodes')
    const actual = (Array.isArray(nodes) ? nodes : []).filter(isRecord)
    const fits =
      actual.length === recipe.nodes.length &&
      recipe.nodes.every((node, index) => {
        const got = actual[index] ?? {}
        return (
          node.depth === got['depth'] &&
          node.kind === got['kind'] &&
          (node.bind === undefined || matches(node.bind, got['bind']))
        )
      })
    if (!fits) reasons.push(`the recipe ${recipe.name} is not as asked`)
  }
  for (const layout of task.layouts ?? []) {
    if (!names(held.output, 'layouts').has(layout.collection)) continue
    const output = await read(reader, 'get_recipe', { name: layout.recipe, changeset: change }, [
      'ok',
      'not_found',
    ])
    const shown = field(output, 'defaultFor')
    if (!Array.isArray(shown) || !shown.includes(layout.collection)) {
      reasons.push(`the layout of ${layout.collection} does not show ${layout.recipe}`)
    }
  }
  return { reasons, sideEffects }
}

function linkFits(
  target: Target,
  link: unknown,
  baseline: readonly Json[],
  entryOf: (key: Key) => Json | undefined,
): boolean {
  if (typeof target === 'number') {
    return canonical(baseline[target]?.['link'] ?? null) === canonical(link ?? null)
  }
  if ('path' in target) return field(link, 'path') === target.path
  const entry = entryOf(target.entry)
  if (entry === undefined) return false
  return field(link, 'entry') === entry['id'] || field(link, 'path') === entry['path']
}
