import { describe, expect, it } from 'vite-plus/test'
import { checkWorkerBuild } from '../guards/worker-build.ts'
import { describeViolations } from '../guards/types.ts'
import { file } from '../support/fixtures.ts'
import { readText } from '../support/repo.ts'

const read = (path: string) => file(path, readText(path))

const config = (path: string, build: string) =>
  file(path, `export default defineConfig({\n  build: {\n${build}\n  },\n})\n`)

const STARTUP = `    minify: true,
    rolldownOptions: {
      output: { codeSplitting: { groups: [{ name: 'startup', tags: ['$initial'] }] } },
    },`

describe('worker build', () => {
  it('the starter builds its Worker as the playground that budgets.json measures, in one startup chunk', () => {
    const violations = checkWorkerBuild({
      playground: read('apps/playground/vite.config.ts'),
      starter: read('templates/starter/vite.config.ts'),
    })
    expect(describeViolations(violations)).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    it('reports a build split at startup', () => {
      expect(
        checkWorkerBuild({
          playground: config('p/vite.config.ts', '    minify: true,'),
          starter: config('s/vite.config.ts', '    minify: true,'),
        }).map((violation) => violation.rule),
      ).toEqual(['worker-build/one-startup-chunk'])
    })

    it('reports a starter that builds otherwise', () => {
      expect(
        checkWorkerBuild({
          playground: config('p/vite.config.ts', STARTUP),
          starter: config('s/vite.config.ts', '    minify: true,'),
        }).map((violation) => violation.rule),
      ).toEqual(['worker-build/as-measured'])
    })
  })
})
