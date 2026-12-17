import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

import { assetHeaders } from '../headers.ts'

describe('the headers of the admin assets', () => {
  it.each([
    ['a path of the app', 'dist/client', () => '../dist/client/admin'],
    ['a whole path', 'elsewhere', (root: string) => join(root, 'elsewhere/admin')],
  ])('are written to _headers beside the folder of the build, given as %s', (_, folder, outDir) => {
    const root = mkdtempSync(join(tmpdir(), 'admin-assets-'))
    mkdirSync(join(root, folder), { recursive: true })
    const plugin = assetHeaders()

    plugin.configResolved({ root: join(root, 'app'), build: { outDir: outDir(root) } })
    plugin.closeBundle()

    expect(readFileSync(join(root, folder, '_headers'), 'utf8')).toBe(
      '/admin/assets/*\n  X-Content-Type-Options: nosniff\n  Cross-Origin-Resource-Policy: same-origin\n  Strict-Transport-Security: max-age=31536000\n',
    )
  })

  it('are written by the build of the app', () => {
    const config = readFileSync(join(import.meta.dirname, '..', 'vite.app.config.ts'), 'utf8')
    expect(config).toContain('    assetHeaders(),\n')
    expect(config).toContain("outDir: '../dist/client/admin'")
  })
})
