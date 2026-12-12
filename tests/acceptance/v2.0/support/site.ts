import type { HollwareRpc } from '../../../../packages/server/src/index.ts'
import type { TestHarness } from 'wrangler'

import { contentFixture } from '../../../fixtures/content.ts'
import { HOLLWARE_WORKER } from '../../../../apps/playground/test/harness/workers.ts'
import {
  agentWith,
  HOLLWARE_URL,
  migrate,
  seedOwnerToken,
  SITE_KEY,
  SITE_WORKER,
  siteFetch,
  type Agent,
  type ToolAnswer,
} from '../../v0.1/support/harness.ts'
import { accessToken, adminCall, ownerSetupLink, register } from '../../v0.3/support/people.ts'

export type Store = 'd1' | 'site'

export const BLOG = {
  en: [
    'agents-write-with-contracts',
    'edge-caching-basics',
    'from-draft-to-published',
    'markdown-as-source-of-truth',
    'one-deployment-many-sites',
  ],
  es: [
    'agentes-que-escriben-con-contratos',
    'cache-en-el-borde',
    'del-borrador-a-publicado',
    'markdown-como-fuente-de-verdad',
    'un-despliegue-muchos-sitios',
  ],
} as const

export const HELP = [
  { slug: 'cuenta', title: 'Cuenta', parent: null },
  { slug: 'facturacion', title: 'Facturación', parent: null },
  { slug: 'pagos', title: 'Pagos', parent: 'facturacion' },
  { slug: 'reembolsos', title: 'Reembolsos', parent: 'pagos' },
] as const

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function field(value: unknown, ...path: string[]): unknown {
  let current = value
  for (const key of path) current = isRecord(current) ? current[key] : undefined
  return current
}

export function post(title: string, group: string, words = 'Plain words, one idea.'): string {
  return [
    '---',
    `title: ${title}`,
    'description: A post that the acceptance suite writes, short and plain.',
    'date: 2026-12-12',
    'tags:',
    '  - acceptance',
    `translationGroup: ${group}`,
    '---',
    '',
    `# ${title}`,
    '',
    words,
    '',
  ].join('\n')
}

interface Statement {
  bind(...values: unknown[]): Statement
  first(): Promise<unknown>
  run(): Promise<unknown>
  all(): Promise<{ results: unknown[] }>
}

interface Database {
  prepare(sql: string): Statement
}

async function database(server: TestHarness): Promise<Database> {
  return (await server.getWorker<{ DB: Database }>(HOLLWARE_WORKER).getEnv()).DB
}

export async function scheduledRuns(server: TestHarness, changeset: string): Promise<unknown[][]> {
  const { results } = await (
    await database(server)
  )
    .prepare(
      "SELECT outcome, error_code AS code FROM audit_log WHERE action = 'schedule.activate' AND target_id = ?1",
    )
    .bind(changeset)
    .all()
  return results.map((row) => [field(row, 'outcome'), field(row, 'code')])
}

export async function cron(server: TestHarness, at = new Date()): Promise<void> {
  await server.getWorker(HOLLWARE_WORKER).scheduled({
    cron: '* * * * *',
    scheduledTime: at,
  })
}

export async function eventually<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
): Promise<T> {
  const deadline = Date.now() + 10_000
  for (;;) {
    const value = await read()
    if (done(value) || Date.now() > deadline) return value
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

export async function moveToSiteStore(server: TestHarness): Promise<void> {
  const db = await database(server)
  await db.prepare("UPDATE sites SET store = 'moving' WHERE id = ?1").bind(SITE_KEY).run()
  const store = await eventually(
    async () => {
      await cron(server)
      return field(
        await db.prepare('SELECT store FROM sites WHERE id = ?1').bind(SITE_KEY).first(),
        'store',
      )
    },
    (value) => value === 'site',
  )
  if (store !== 'site') throw new Error(`the site did not move to its SiteStore: ${String(store)}`)
}

export async function seenOf(agent: Agent, id: string): Promise<Record<string, unknown>> {
  const shown = (await agent.call('get_changeset', { id })).output
  return {
    generation: field(shown, 'changeset', 'generation'),
    hash: field(shown, 'hash'),
    base: field(shown, 'base'),
  }
}

export function expectOutcome(answer: ToolAnswer, outcome: string): ToolAnswer {
  if (answer.output['outcome'] !== outcome) {
    throw new Error(`expected ${outcome}: ${JSON.stringify(answer.output)}`)
  }
  return answer
}

export async function entryNamed(
  agent: Agent,
  collection: string,
  locale: string,
  slug: string,
  changeset?: string,
): Promise<{ id: string; version: number }> {
  const read = await agent.call('get_entry', {
    collection,
    locale,
    slug,
    ...(changeset === undefined ? {} : { changeset }),
  })
  const id = field(read.output, 'entry', 'id')
  const version = field(read.output, 'entry', 'version')
  if (typeof id !== 'string' || typeof version !== 'number') {
    throw new Error(`no entry ${collection}/${locale}/${slug}: ${JSON.stringify(read.output)}`)
  }
  return { id, version }
}

async function publishCorpus(agent: Agent): Promise<void> {
  const drafts: { id: string; version: number }[] = []
  for (const locale of ['en', 'es'] as const) {
    for (const slug of BLOG[locale]) {
      const created = await agent.call('create_draft', {
        collection: 'blog',
        locale,
        slug,
        markdown: contentFixture(`blog/${locale}/${slug}.md`),
      })
      drafts.push({
        id: String(field(created.output, 'entry', 'id')),
        version: Number(field(created.output, 'entry', 'version')),
      })
    }
  }
  const [first, ...rest] = drafts
  if (first === undefined) throw new Error('no drafts')
  expectOutcome(await agent.call('publish', { ...first, group: rest }), 'published')
  for (const page of HELP) {
    const created = await agent.call('create_draft', {
      collection: 'help',
      locale: 'es',
      slug: page.slug,
      markdown: `---\ntitle: ${page.title}\n---\n\nTexto de ${page.title}.\n`,
      ...(page.parent === null ? {} : { parent: page.parent }),
    })
    expectOutcome(
      await agent.call('publish', {
        id: field(created.output, 'entry', 'id'),
        version: field(created.output, 'entry', 'version'),
      }),
      'published',
    )
  }
}

export async function publishDirectly(agent: Agent, slug: string, title: string): Promise<void> {
  const created = await agent.call('create_draft', {
    collection: 'blog',
    locale: 'en',
    slug,
    markdown: post(title, slug),
  })
  const draft = {
    id: field(created.output, 'entry', 'id'),
    version: field(created.output, 'entry', 'version'),
  }
  let published = await agent.call('publish', draft)
  if (published.output['outcome'] === 'needs_acknowledgement') {
    published = await agent.call('publish', {
      ...draft,
      acknowledgeWarnings: field(published.output, 'verdict', 'warnings'),
    })
  }
  expectOutcome(published, 'published')
}

export const BOOKKEEPING = ['version', 'updatedAt', 'hasUnpublishedChanges'] as const

function withoutBookkeeping(key: string, value: unknown): unknown {
  if (BOOKKEEPING.some((name) => name === key)) return undefined
  if (key === 'lastPublication' && isRecord(value)) return { ...value, at: undefined }
  return value
}

export interface Person {
  call(operation: string, input: Record<string, unknown>): Promise<Record<string, unknown>>
  get(path: string): Promise<unknown>
  post(path: string): Promise<Record<string, unknown>>
}

export interface Site {
  readonly agent: Agent
  readonly person: Person
  published(options?: { readonly bookkeeping: boolean }): Promise<string>
  pages(): Promise<string>
  rpc(): Promise<HollwareRpc>
}

export async function openSite(server: TestHarness, store: Store): Promise<Site> {
  await server.listen()
  await migrate(server)
  const agent = agentWith(server, await seedOwnerToken(server))
  await publishCorpus(agent)
  if (store === 'site') await moveToSiteStore(server)
  const cookie = await register(server, await ownerSetupLink(server, SITE_KEY), 'Olga')
  const admin = await accessToken(server, cookie, 'v1')
  const rpc = async () =>
    (await server.getWorker<{ HOLLWARE: HollwareRpc }>(SITE_WORKER).getEnv()).HOLLWARE
  const pages = async () => {
    const paths = [
      '/blog/',
      '/en/blog/',
      ...BLOG.en.map((slug) => `/en/blog/${slug}/`),
      ...BLOG.es.map((slug) => `/blog/${slug}/`),
      '/en/blog/written-in-a-changeset/',
      '/en/blog/published-meanwhile/',
      '/en/blog/published-before-its-time/',
      '/en/blog/published-after-it-went-live/',
    ]
    const served: string[] = []
    for (const path of paths) {
      const response = await siteFetch(server, path)
      served.push(`${path} ${response.status}\n${await response.text()}`)
    }
    return served.join('\n\n')
  }
  return {
    agent,
    rpc,
    pages,
    person: {
      async call(operation, input) {
        const answer = await adminCall(server, admin, `/v1/ops/${operation}`, input)
        return { status: answer.status, ...answer.body }
      },
      async get(path) {
        const response = await server.fetch(`${HOLLWARE_URL}${path}`, {
          headers: { authorization: `Bearer ${admin}` },
        })
        return { status: response.status, body: await response.json() }
      },
      async post(path) {
        const answer = await adminCall(server, admin, path, {})
        return { status: answer.status, ...answer.body }
      },
    },
    async published(options = { bookkeeping: true }) {
      const hollware = await rpc()
      const read: Record<string, unknown> = {}
      for (const [collection, locales] of [
        ['blog', ['en', 'es']],
        ['help', ['es']],
      ] as const) {
        for (const locale of locales) {
          const listed = await hollware.listEntries(SITE_KEY, collection, { locale, limit: 100 })
          read[`${collection}/${locale}`] = listed
          for (const entry of listed.entries ?? []) {
            read[`${collection}/${locale}/${entry.slugPath}`] = await hollware.getEntry(
              SITE_KEY,
              collection,
              entry.slug,
              locale,
              { formats: ['markdown', 'html'] },
            )
          }
        }
      }
      read['navigation'] = await hollware.getNavigation(SITE_KEY, 'help', { locale: 'es' })
      read['redirects'] = await hollware.listRedirects(SITE_KEY, { limit: 100 })
      for (const path of [
        '/ayuda/facturacion/pagos/reembolsos/',
        '/ayuda/facturacion/pagos/devoluciones/',
      ]) {
        read[path] = await hollware.resolvePath(SITE_KEY, path)
      }
      const kept = options.bookkeeping ? read : JSON.parse(JSON.stringify(read), withoutBookkeeping)
      return `${JSON.stringify(kept, null, 1)}\n\n${await pages()}`
    },
  }
}
