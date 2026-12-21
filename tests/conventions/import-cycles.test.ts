import { describe, expect, it } from 'vite-plus/test'
import { checkImportCycles, CYCLE_FREE_ROOTS } from '../guards/import-cycles.ts'
import { describeViolations } from '../guards/types.ts'
import { file } from '../support/fixtures.ts'
import { readRepoFiles } from '../support/repo.ts'

const isChecked = (path: string) =>
  CYCLE_FREE_ROOTS.some((root) => path.startsWith(root)) && path.endsWith('.ts')

describe('import cycles', () => {
  it('packages/core/src, packages/server/src and packages/client/src import no module that imports them back', () => {
    const sources = readRepoFiles(isChecked)
    expect(sources.map((source) => source.path)).toEqual(
      expect.arrayContaining([
        'packages/core/src/index.ts',
        'packages/server/src/auth/token.ts',
        'packages/server/src/ops/changesets.ts',
        'packages/client/src/index.ts',
        'packages/client/src/hollware.ts',
      ]),
    )
    expect(describeViolations(checkImportCycles(sources))).toEqual([])
  })

  describe('self-test: the guard fails on a bad fixture', () => {
    const src = 'packages/server/src'

    it('reports modules that import each other, through any number of modules, once per cycle', () => {
      expect(
        checkImportCycles([
          file(`${src}/a.ts`, "import { b } from './b.ts'\nexport const a = b"),
          file(`${src}/b.ts`, "import { c } from './ops/c.ts'\nexport const b = c"),
          file(`${src}/ops/c.ts`, "export { a as c } from '../a.ts'"),
          file(`${src}/d.ts`, "import { d } from './d.ts'\nexport const e = d"),
          file(`${src}/e.ts`, "export * from './f.ts'"),
          file(`${src}/f.ts`, "import { e } from './e.ts'\nexport const f = e"),
        ]).map(({ rule, file, message }) => [rule, file, message.split(':')[0]]),
      ).toEqual([
        [
          'import-cycles',
          `${src}/a.ts`,
          `imports itself through ${src}/a.ts, ${src}/b.ts, ${src}/ops/c.ts`,
        ],
        ['import-cycles', `${src}/d.ts`, `imports itself through ${src}/d.ts`],
        ['import-cycles', `${src}/e.ts`, `imports itself through ${src}/e.ts, ${src}/f.ts`],
      ])
    })

    it('accepts a cycle closed only by a type import or by import()', () => {
      expect(
        checkImportCycles([
          file(`${src}/a.ts`, "import { b } from './b.ts'\nexport const a = b"),
          file(
            `${src}/b.ts`,
            [
              "import type { A } from './a.ts'",
              "import { type A as B } from './a.ts'",
              "export type { A as C } from './a.ts'",
              "export { type A as D } from './a.ts'",
              "export const b = async (): Promise<A | B> => (await import('./a.ts')).a",
            ].join('\n'),
          ),
        ]),
      ).toEqual([])
    })

    it('reports a cycle closed by an import that names a type and a value', () => {
      expect(
        checkImportCycles([
          file(`${src}/a.ts`, "import { b } from './b.ts'\nexport const a = b"),
          file(`${src}/b.ts`, "import { a, type A } from './a.ts'\nexport const b: A = a"),
        ]).map(({ file }) => file),
      ).toEqual([`${src}/a.ts`])
    })

    it('ignores packages and files outside the sources it was given', () => {
      expect(
        checkImportCycles([
          file(`${src}/a.ts`, "import { b } from '@hollware/core'\nimport './missing.ts'"),
        ]),
      ).toEqual([])
    })
  })
})
