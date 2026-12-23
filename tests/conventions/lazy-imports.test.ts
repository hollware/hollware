import { describe, expect, it } from 'vite-plus/test'
import { checkLazyImports } from '../guards/lazy-imports.ts'
import { describeViolations } from '../guards/types.ts'
import { file } from '../support/fixtures.ts'
import { readRepoFiles } from '../support/repo.ts'

const isWorkerSource = (path: string) => /^packages\/(?:core|server)\/src\/.+\.ts$/.test(path)

describe('lazy imports', () => {
  it('core and server name what they use of each package they import lazily', () => {
    const sources = readRepoFiles(isWorkerSource)
    expect(sources.length).toBeGreaterThan(100)
    expect(describeViolations(checkLazyImports(sources))).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    const check = (text: string) => checkLazyImports([file('packages/core/src/a.ts', text)])

    it('accepts a package destructured where it is awaited, and a module of its own loaded whole', () => {
      expect(
        check(
          [
            "const { load } = await import('js-yaml')",
            "const { default: alert } = await import('comark/plugins/alert')",
            "const parts = await import('./parts.ts')",
            "type Loaded = typeof import('comark')",
          ].join('\n'),
        ),
      ).toEqual([])
    })

    it('reports a package loaded whole, in a list, by a member or kept as a promise', () => {
      expect(check("const yaml = await import('js-yaml')")).toEqual([
        {
          rule: 'lazy-imports/whole',
          file: 'packages/core/src/a.ts',
          message:
            "line 1 loads all of js-yaml: name what it uses, as in const { a } = await import('js-yaml'), so the build of the Worker leaves out the rest",
        },
      ])
      expect(
        check(
          [
            "const [a] = await Promise.all([import('comark')])",
            "const b = (await import('comark/render')).render",
            "const c = import('@cfworker/json-schema')",
          ].join('\n'),
        ).map((violation) => violation.message.split(':')[0]),
      ).toEqual([
        'line 1 loads all of comark',
        'line 2 loads all of comark/render',
        'line 3 loads all of @cfworker/json-schema',
      ])
    })
  })
})
