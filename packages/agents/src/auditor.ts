import { outOfReach, type Hollware, type ToolOutput } from './hollware.ts'
import { MAX_PAGES, readableEntriesOf } from './listing.ts'
import { mapMemory, type Memory } from './memory.ts'
import { list, number, record, text, type Json } from './read.ts'

/** Where the weekly report goes: a draft in a collection of the site, and a webhook if set. */
export interface ReportOptions {
  readonly collection: string
  readonly locale: string
  /** The frontmatter of the report of a day (YYYY-MM-DD), as the collection's schema asks. */
  readonly frontmatter?: (day: string) => Readonly<Record<string, string>>
}

export interface AuditorDeps {
  readonly hollware: Hollware
  readonly webhook?: ((report: string) => Promise<void>) | undefined
}

export interface AuditOptions {
  readonly report: ReportOptions
  /** The day of the report, YYYY-MM-DD. */
  readonly day: string
  /** An entry read this much but not updated in these many days is out of date. */
  readonly staleDays?: number
}

export interface Finding {
  readonly kind: 'stale' | 'contract'
  readonly where: string
  readonly what: string
}

function yamlValue(value: string): string {
  return JSON.stringify(value)
}

export interface Coverage {
  readonly checked: readonly {
    readonly collection: string
    readonly read: number
    readonly listed: number
  }[]
  readonly unread: readonly string[]
  readonly statistics: boolean
  readonly most: number
}

const EVERYTHING: Coverage = { checked: [], unread: [], statistics: true, most: MAX_PAGES * 100 }

export function reportOf(
  day: string,
  findings: readonly Finding[],
  report: ReportOptions,
  coverage: Coverage = EVERYTHING,
): string {
  const frontmatter = report.frontmatter?.(day) ?? {
    title: `Content audit of ${day}`,
    description: `What the weekly audit of ${day} found: read but old, and failing contracts.`,
  }
  const lines = [
    '---',
    ...Object.entries(frontmatter).map(([key, value]) => `${key}: ${yamlValue(value)}`),
    '---',
    '',
  ]
  lines.push(`# Content audit of ${day}`, '')
  const stale = findings.filter((finding) => finding.kind === 'stale')
  const failing = findings.filter((finding) => finding.kind === 'contract')
  lines.push('## Read a lot, updated long ago', '')
  lines.push(
    ...(!coverage.statistics
      ? ['Not checked: the statistics of the site are unavailable.']
      : stale.length === 0
        ? ['Nothing.']
        : stale.map((finding) => `- ${finding.where}: ${finding.what}`)),
    '',
  )
  lines.push('## Published, and failing the contracts now', '')
  lines.push(
    ...(failing.length === 0
      ? [
          coverage.checked.every((one) => one.read === 0) &&
          (coverage.checked.length === 0 ||
            coverage.unread.length > 0 ||
            coverage.checked.some((one) => one.listed > 0))
            ? 'Not checked.'
            : coverage.unread.length === 0 &&
                coverage.checked.every(
                  (one) => one.read === one.listed && one.listed < coverage.most,
                )
              ? 'Nothing.'
              : 'Nothing in what this audit read.',
        ]
      : failing.map((finding) => `- ${finding.where}: ${finding.what}`)),
    '',
  )
  if (coverage.checked.length > 0 || coverage.unread.length > 0) {
    lines.push('## What this audit read', '')
    lines.push(
      `Checked: ${coverage.checked.length === 0 ? 'no collection' : coverage.checked.map((one) => `${one.collection} (${one.read} of the ${one.listed} entries listed${one.listed < coverage.most ? '' : ', the most it lists'})`).join(', ')}.`,
    )
    if (coverage.unread.length > 0) {
      lines.push(`Not checked, as this credential cannot read them: ${coverage.unread.join(', ')}.`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

function problemsOf(verdict: Json): string[] {
  return [...list(verdict['errors']), ...list(verdict['warnings'])].map(
    (problem) =>
      `${String(problem['severity'])} ${String(problem['contract'])}: ${String(problem['message'])}`,
  )
}

export const AUDIT_STATE = 'audit:state'

const unnamed = new WeakMap<Hollware, string>()

function unnamedOf(hollware: Hollware): string {
  const known = unnamed.get(hollware) ?? `unnamed-${crypto.randomUUID()}`
  unnamed.set(hollware, known)
  return known
}

async function stateKey(hollware: Hollware, site: Json): Promise<string> {
  const credential = (await hollware.credential?.()) ?? unnamedOf(hollware)
  return `grant:${credential}:${AUDIT_STATE}:${text(site['key']) ?? ''}`
}

export interface AuditState {
  readonly offset: number
  readonly found: Readonly<
    Record<
      string,
      {
        readonly id: string
        readonly version: number
        readonly problems: readonly string[]
        readonly at: string
      }
    >
  >
}

const NOTHING_YET: AuditState = { offset: 0, found: {} }

interface Published {
  readonly where: string
  readonly id: string
  readonly version: number
  readonly ref: { readonly collection: string; readonly locale: string; readonly slug: string }
}

const CALLS = 50

const LISTING_CALLS = 24

interface AuditListing {
  readonly most: number
  readonly perRun: number
  readonly site: Json
  readonly entries: readonly Published[]
  readonly listed: Readonly<Record<string, number>>
  readonly unread: readonly string[]
}

async function listAudited(
  hollware: Hollware,
  report: Pick<ReportOptions, 'collection'>,
): Promise<AuditListing> {
  const site = record((await hollware.call('describe_site', {}))['site'])
  const entries: Published[] = []
  const listed: Record<string, number> = {}
  const unread: string[] = []
  const collections = list(site['collections'])
    .map(({ name }) => text(name))
    .filter((name) => name !== null)
    .filter((name) => name !== report.collection)
  const pages = Math.min(MAX_PAGES, Math.max(1, Math.floor(LISTING_CALLS / collections.length)))
  const left = CALLS - 1 - pages * collections.length
  const perRun = Math.min(12, Math.max(1, Math.floor(left / 2)))
  for (const collection of collections) {
    const published = await readableEntriesOf(hollware, { collection, status: 'published' }, pages)
    if (published === null) {
      unread.push(collection)
      continue
    }
    listed[collection] = published.length
    for (const entry of published) {
      const id = text(entry['id'])
      const locale = text(entry['locale'])
      const slug = text(entry['slug'])
      if (id === null || locale === null || slug === null) continue
      const where = `${collection}/${locale}/${slug}`
      const version = number(entry['version']) ?? 0
      entries.push({ where, id, version, ref: { collection, locale, slug } })
    }
  }
  return { site, entries, listed, unread, most: pages * 100, perRun }
}

function foundIn(state: AuditState, listing: AuditListing) {
  const entries = new Map(listing.entries.map((entry) => [entry.where, entry]))
  return Object.entries(state.found).filter(([where, { id, version }]) => {
    const entry = entries.get(where)
    return entry?.id === id && entry.version === version
  })
}

function stateOf(text_: string | null): AuditState {
  if (text_ === null) return NOTHING_YET
  try {
    const parsed = record(JSON.parse(text_))
    return {
      offset: number(parsed['offset']) ?? 0,
      found: Object.fromEntries(
        Object.entries(record(parsed['found'])).map(([key, value]) => {
          const one = record(value)
          const problems = Array.isArray(one['problems']) ? one['problems'].map(String) : []
          return [
            key,
            {
              id: text(one['id']) ?? '',
              version: number(one['version']) ?? 0,
              problems,
              at: text(one['at']) ?? '',
            },
          ]
        }),
      ),
    }
  } catch {
    return NOTHING_YET
  }
}

export interface StepDeps {
  readonly hollware: Hollware
  readonly memory: Memory
}

/**
 * One step of the audit: the next `perRun` published entries of the site (outside the report's
 * collection), each checked against the contracts as they are now, and what was found kept in the
 * memory. A step reads a dozen entries, two calls each, so that a run stays within the fifty calls
 * a free Worker has; the steps go round the entries, and the report is written from them.
 */
export async function auditStep(
  deps: StepDeps,
  options: { readonly report: ReportOptions; readonly now: string; readonly perRun?: number },
): Promise<{ readonly checked: number }> {
  const audited = await listAudited(deps.hollware, options.report)
  const { entries } = audited
  const key = await stateKey(deps.hollware, audited.site)
  const state = stateOf(await deps.memory.get(key))
  const found = Object.fromEntries(foundIn(state, audited))
  const count = Math.min(options.perRun ?? audited.perRun, entries.length)
  let checked = 0
  for (let step = 0; step < count; step++) {
    const next = entries[(state.offset + step) % entries.length]
    if (next === undefined) continue
    const { ref, where, version } = next
    const entry = record(
      (await deps.hollware.call('get_entry', { ...ref, published: true }))['entry'],
    )
    const markdown = text(entry['markdown'])
    const id = text(entry['id'])
    if (markdown === null || id === null) {
      delete found[where]
      continue
    }
    const verdict = record(
      (await deps.hollware.call('validate', { ...ref, markdown, id }))['verdict'],
    )
    checked++
    found[where] = {
      id,
      version: number(entry['version']) ?? version,
      problems: problemsOf(verdict),
      at: options.now,
    }
  }
  const offset = entries.length === 0 ? 0 : (state.offset + count) % entries.length
  await deps.memory.put(key, JSON.stringify({ offset, found }), 30 * 86_400)
  return { checked }
}

/**
 * The report of the audit: the most read pages whose entry has not changed in `staleDays`, and
 * what the steps of the last eight days found. It is saved as a draft (never published) in the
 * report's collection, its slug the day, and posted to the webhook when there is one.
 */
export async function writeReport(
  deps: AuditorDeps & StepDeps,
  options: AuditOptions,
): Promise<{ readonly findings: number }> {
  const staleDays = options.staleDays ?? 180
  const findings: Finding[] = []
  const audited = await listAudited(deps.hollware, options.report)
  const stats: ToolOutput | null = await deps.hollware
    .call('content_stats', { days: 30, limit: 20 })
    .catch((error: unknown) => {
      if (outOfReach(error)) return null
      throw error
    })
  const cutoff = Date.parse(options.day) - staleDays * 86_400_000
  for (const page of list(stats?.['pages'])) {
    const entry = record(page['entry'])
    const updated = text(entry['updatedAt'])
    if (updated === null || Date.parse(updated) > cutoff) continue
    findings.push({
      kind: 'stale',
      where: `${String(page['path'])} (${String(entry['collection'])}/${String(entry['locale'])}/${String(entry['slug'])})`,
      what: `${number(page['views']) ?? 0} views in 30 days, last updated ${updated.slice(0, 10)}`,
    })
  }
  const since = Date.parse(options.day) - 8 * 86_400_000
  const until = Date.parse(options.day) + 86_400_000
  const state = stateOf(await deps.memory.get(await stateKey(deps.hollware, audited.site)))
  const found = foundIn(state, audited)
    .filter(([, { at }]) => Date.parse(at) >= since && Date.parse(at) < until)
    .sort(([a], [b]) => a.localeCompare(b))
  for (const [where, { problems }] of found) {
    for (const problem of problems) findings.push({ kind: 'contract', where, what: problem })
  }
  const report = reportOf(options.day, findings, options.report, {
    checked: Object.entries(audited.listed).map(([collection, listed]) => ({
      collection,
      read: found.filter(([where]) => where.startsWith(`${collection}/`)).length,
      listed,
    })),
    unread: audited.unread,
    most: audited.most,
    statistics: stats !== null && stats['outcome'] !== 'unavailable',
  })
  const slug = `audit-${options.day}`
  const target = list(audited.site['collections']).find(
    (one) => one['name'] === options.report.collection,
  )
  const stable = text(record(record(target?.['contentVersions'])['aliases'])['stable'])
  const where = {
    collection: options.report.collection,
    locale: options.report.locale,
    slug,
    ...(stable === null ? {} : { contentVersion: stable }),
  }
  const existing = record((await deps.hollware.call('get_entry', where))['entry'])
  const { outcome } =
    text(existing['id']) === null
      ? await deps.hollware.call('create_draft', { ...where, markdown: report })
      : await deps.hollware.call('update_draft', {
          id: existing['id'],
          version: existing['version'],
          markdown: report,
        })
  if (outcome !== 'saved' && outcome !== 'unchanged') {
    throw new Error(`The report ${slug} was not saved: ${String(outcome)}`)
  }
  await deps.webhook?.(report)
  return { findings: findings.length }
}

/** A whole audit at once, every published entry and then the report: for a site with few entries. */
export async function audit(
  deps: AuditorDeps & Partial<StepDeps>,
  options: AuditOptions,
): Promise<{ readonly findings: number }> {
  const memory = deps.memory ?? mapMemory()
  await auditStep(
    { hollware: deps.hollware, memory },
    {
      report: options.report,
      now: `${options.day}T00:00:00.000Z`,
      perRun: Number.POSITIVE_INFINITY,
    },
  )
  return writeReport({ ...deps, memory }, options)
}
