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
    it('reports a build with no startup group, in either project', () => {
      expect(
        checkWorkerBuild({
          playground: config('p/vite.config.ts', '    minify: true,'),
          starter: config('s/vite.config.ts', STARTUP),
        }).map(({ rule, file }) => [rule, file]),
      ).toEqual([
        ['worker-build/one-startup-chunk', 'p/vite.config.ts'],
        ['worker-build/as-measured', 's/vite.config.ts'],
      ])
      expect(
        checkWorkerBuild({
          playground: config('p/vite.config.ts', STARTUP),
          starter: config('s/vite.config.ts', '    minify: true,'),
        }).map(({ rule, file }) => [rule, file]),
      ).toEqual([['worker-build/as-measured', 's/vite.config.ts']])
    })

    it('reports a startup group that is not the one of the startup', () => {
      const other = STARTUP.replace("'$initial'", "'$dynamic'")
      expect(
        checkWorkerBuild({
          playground: config('p/vite.config.ts', other),
          starter: config('s/vite.config.ts', other),
        }),
      ).toEqual([
        expect.objectContaining({
          rule: 'worker-build/one-startup-chunk',
          file: 'p/vite.config.ts',
        }),
      ])
    })

    it('reports a starter that builds otherwise', () => {
      expect(
        checkWorkerBuild({
          playground: config('p/vite.config.ts', STARTUP),
          starter: config('s/vite.config.ts', STARTUP.replace('minify: true', 'minify: false')),
        }),
      ).toEqual([
        expect.objectContaining({ rule: 'worker-build/as-measured', file: 's/vite.config.ts' }),
      ])
    })

    it('reads a checkout with CRLF line endings as one with LF', () => {
      const crlf = (path: string) => {
        const lf = config(path, STARTUP)
        return file(path, lf.text.replaceAll('\n', '\r\n'))
      }
      expect(
        checkWorkerBuild({
          playground: crlf('p/vite.config.ts'),
          starter: crlf('s/vite.config.ts'),
        }),
      ).toEqual([])
    })
  })
})
