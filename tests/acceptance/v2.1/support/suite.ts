import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { createPlaygroundHarness, SITE_KEY } from '../../v0.1/support/harness.ts'
import {
  eventually,
  expectOutcome,
  field,
  HELP,
  isRecord,
  openSite,
  type Site,
} from '../../v2.0/support/site.ts'

const PATHS = [
  '/ayuda/cuenta/',
  '/ayuda/facturacion/',
  '/ayuda/facturacion/pagos/',
  '/ayuda/facturacion/pagos/reembolsos/',
  '/blog/cache-en-el-borde/',
] as const

function inVersion(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(inVersion)
  if (!isRecord(value)) return value
  const mapped = Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      key === 'frontmatter' ? inner : inVersion(inner),
    ]),
  )
  return value['collection'] === 'help' ? { ...mapped, contentVersion: '1.x' } : mapped
}

export function contentVersionsSuite(): void {
  const server = createPlaygroundHarness()
  let site: Site

  beforeAll(async () => {
    site = await openSite(server)
  })

  afterAll(async () => {
    await server.close()
  })

  async function reads(): Promise<Record<string, unknown>> {
    const rpc = await site.rpc()
    const read: Record<string, unknown> = {}
    for (const page of HELP) {
      read[`help/es/${page.slug}`] = await rpc.getEntry(SITE_KEY, 'help', page.slug, 'es', {
        formats: ['markdown', 'html'],
      })
    }
    for (const path of PATHS) read[path] = await rpc.resolvePath(SITE_KEY, path)
    return read
  }

  describe('AC-2.1-1: enabling versions on a collection changes no URL', () => {
    it('answers every resolvePath and getEntry as before, plus the version it read', async () => {
      const before = await reads()

      expectOutcome(
        await site.agent.call('enable_content_versions', { collection: 'help', key: '1.x' }),
        'updated',
      )
      const after = await eventually(reads, (read) =>
        Object.values(read).some((answer) => field(answer, 'entry', 'contentVersion') === '1.x'),
      )

      expect(after).toEqual(inVersion(before))
      expect(field(after, '/ayuda/facturacion/pagos/reembolsos/')).toEqual({
        outcome: 'ok',
        collection: 'help',
        contentVersion: '1.x',
        locale: 'es',
        slug: 'reembolsos',
        path: '/ayuda/facturacion/pagos/reembolsos/',
      })
    })

    it('reads the version over MCP, and refuses a write that names none', async () => {
      const read = await site.agent.call('get_entry', {
        collection: 'help',
        locale: 'es',
        slug: 'cuenta',
      })
      const write = await site.agent.call('create_draft', {
        collection: 'help',
        locale: 'es',
        slug: 'contacto',
        markdown: '---\ntitle: Contacto\n---\n\nTexto de Contacto.\n',
      })

      expect([
        field(read.output, 'entry', 'collection'),
        field(read.output, 'entry', 'contentVersion'),
      ]).toEqual(['help', '1.x'])
      expect([write.isError, write.output['code']]).toEqual([true, 'invalid_input'])
    })
  })
}
