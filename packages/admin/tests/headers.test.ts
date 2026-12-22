import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, relative } from 'node:path'
import { resolveConfig } from 'vite-plus'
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

  it('are written by the build of the app, beside the folder it builds', async () => {
    const admin = join(import.meta.dirname, '..')
    const resolved = await resolveConfig(
      { configFile: join(admin, 'vite.app.config.ts'), logLevel: 'silent' },
      'build',
    )
    const plugin = resolved.plugins.find(({ name }) => name === 'hollware-asset-headers')
    const root = mkdtempSync(join(tmpdir(), 'admin-build-'))
    expect(resolve(resolved.root, resolved.build.outDir)).toBe(join(admin, 'dist/client/admin'))
    mkdirSync(join(root, 'dist/client'), { recursive: true })

    Reflect.apply(Object(plugin).configResolved, plugin, [
      { root: join(root, relative(admin, resolved.root)), build: resolved.build },
    ])
    Reflect.apply(Object(plugin).closeBundle, plugin, [])

    expect([
      resolved.build.outDir,
      readFileSync(join(root, 'dist/client', '_headers'), 'utf8'),
    ]).toEqual([
      '../dist/client/admin',
      '/admin/assets/*\n  X-Content-Type-Options: nosniff\n  Cross-Origin-Resource-Policy: same-origin\n  Strict-Transport-Security: max-age=31536000\n',
    ])
  })
})
