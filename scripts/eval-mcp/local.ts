import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '../..')

export async function bootLocal(build: boolean) {
  if (build) {
    for (const project of ['apps/playground', 'examples/worker-site']) {
      const cwd = join(ROOT, project)
      execFileSync(join(cwd, 'node_modules/.bin/vp'), ['build'], { cwd, stdio: 'inherit' })
    }
  }
  const { runnerImport } = await import('vite-plus')
  const { module } = await runnerImport<
    typeof import('../../tests/acceptance/v2.2/support/eval-site.ts')
  >(join(ROOT, 'tests/acceptance/v2.2/support/eval-site.ts'), {
    configFile: false,
    root: ROOT,
    logLevel: 'error',
  })
  const { server, provision } = await module.bootEvalSites()
  return { server, provision, corpus: module.CORPUS }
}
