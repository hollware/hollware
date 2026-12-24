import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach } from 'vite-plus/test'

export const CLOUDFLARE_CONFIG = `import { bindings, defineConfig } from 'cf/config'

export default defineConfig({
  worker: {
    name: 'my-hollware',
    compatibilityDate: '2026-10-06',
    env: {
      DB: bindings.d1({ name: 'my-hollware', id: '00000000-0000-0000-0000-000000000000' }),
    },
  },
})
`

export function configWithPublicUrl(url: string): string {
  return CLOUDFLARE_CONFIG.replace(
    '    env: {\n',
    `    env: {\n      HOLLWARE_PUBLIC_URL: bindings.text('${url}'),\n`,
  )
}

const CF_PACKAGE = realpathSync(fileURLToPath(new URL('../../node_modules/cf', import.meta.url)))

export interface TempDirs {
  make: (files?: Record<string, string>) => string
}

export function tempDirs(): TempDirs {
  const directories: string[] = []
  afterEach(() => {
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })
  return {
    make: (files = {}) => {
      const directory = mkdtempSync(join(tmpdir(), 'hollware-cli-test-'))
      directories.push(directory)
      if ('cloudflare.config.ts' in files) {
        mkdirSync(join(directory, 'node_modules'))
        symlinkSync(CF_PACKAGE, join(directory, 'node_modules', 'cf'))
      }
      for (const [path, content] of Object.entries(files)) {
        const file = join(directory, path)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, content)
      }
      return directory
    },
  }
}
