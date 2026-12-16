import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'
import { testFilesToCheck } from '../guards/disabled-tests.ts'
import { DERIVED_EXPECTED, exceptionValues, OTHER_TEST_RUNNERS } from '../guards/exceptions.ts'
import {
  checkDerivedExpected,
  checkOwnMocks,
  checkUnresolvedImports,
  checkWeakAssertions,
} from '../guards/test-bar.ts'
import type { TextFile } from '../guards/types.ts'
import { describeViolations } from '../guards/types.ts'
import { parseManifests } from '../guards/workspace.ts'
import { BindingResolver, type Bindings } from '../support/bindings.ts'
import { file } from '../support/fixtures.ts'
import { readRepoFiles, repoFiles } from '../support/repo.ts'
import { listedTestFiles } from '../support/vitest-list.ts'
import { workspaceManifests } from '../support/workspace.ts'

function testFiles() {
  const selected = new Set(
    testFilesToCheck({
      files: repoFiles(),
      listed: listedTestFiles().map((entry) => entry.file),
      runnerDirectories: OTHER_TEST_RUNNERS.entries.map((runner) => runner.dir),
    }),
  )
  return readRepoFiles((path) => selected.has(path))
}

function packageNames(): string[] {
  return parseManifests(workspaceManifests()).manifests.flatMap((manifest) =>
    typeof manifest.json['name'] === 'string' ? [manifest.json['name']] : [],
  )
}

const PATH = 'packages/core/tests/slug.test.ts'

const MODULES: readonly TextFile[] = [
  file(
    'packages/core/src/slug.ts',
    [
      'export function slug(text: string): string { return text.toLowerCase() }',
      'export function normalize(text: string): string { return text.trim() }',
    ].join('\n'),
  ),
  file('packages/core/src/text.ts', 'export function render(text: string): string { return text }'),
  file(
    'packages/core/src/store.ts',
    'export const store = { get: (key: string) => key }\nexport default store',
  ),
  file(
    'packages/core/src/barrel.ts',
    [
      "export { slug as slugOf } from './slug.ts'",
      "export * from './text.ts'",
      "export { default as base } from './store.ts'",
    ].join('\n'),
  ),
  file(
    'packages/core/tests/support/framework.ts',
    "export { it as spec, expect as check } from 'vite-plus/test'",
  ),
  file(
    'packages/core/tests/support/pages.ts',
    [
      "import { expect } from 'vite-plus/test'",
      "import { slug } from '../../src/slug.ts'",
      "import { render } from '../../src/text.ts'",
      'export function expectPage(text: string): void { expect(render(text)).toBe(slug(text)) }',
    ].join('\n'),
  ),
  file(
    'packages/core/tests/support/install-mocks.ts',
    "import { vi } from 'vite-plus/test'\nvi.mock('../../src/store.ts')",
  ),
  file(
    'packages/core/tests/support/checks.ts',
    [
      "import { expect, vi } from 'vite-plus/test'",
      'export function exists(value: unknown): void { expect(value).toBeDefined() }',
      'export function exact(value: unknown): void { expect(value).toEqual({ id: 1 }) }',
      'export function sample(text: string): string { return `${text}!` }',
      "export function replace(): void { vi.doMock('../../src/slug.ts') }",
    ].join('\n'),
  ),
]

const resolver = new BindingResolver()

afterAll(() => {
  resolver.close()
})

function fixture(lines: readonly string[]): { tests: TextFile[]; bindings: Bindings } {
  const tests = [file(PATH, lines.join('\n'))]
  return { tests, bindings: resolver.open([...tests, ...MODULES], { virtual: true }) }
}

describe('the test bar', () => {
  const tests = testFiles()
  let bindings: Bindings

  beforeAll(() => {
    bindings = resolver.open(tests, { virtual: false })
  }, 60_000)

  it('reads every test file', () => {
    expect(tests.map((test) => test.path)).toEqual(
      expect.arrayContaining([
        'packages/core/tests/contracts/hash.test.ts',
        'packages/nuxt/tests/webhook.test.ts',
        'apps/playground/test/harness/site.test.ts',
      ]),
    )
    expect(tests.length).toBeGreaterThan(40)
  })

  it('no test asserts only that a value exists, is truthy or was called', () => {
    expect(describeViolations(checkWeakAssertions({ tests, bindings }))).toEqual([])
  }, 60_000)

  it('no expected value is computed by the code under test, but DERIVED_EXPECTED', () => {
    const allowed = exceptionValues(DERIVED_EXPECTED)
    expect(describeViolations(checkDerivedExpected({ tests, bindings, allowed }))).toEqual([])
  }, 60_000)

  it('no test mocks a module of this repository', () => {
    const packages = packageNames()
    expect(packages).toEqual(expect.arrayContaining(['@hollware/server', 'hollware']))
    expect(describeViolations(checkOwnMocks({ tests, bindings, packages }))).toEqual([])
  }, 60_000)

  it('every import of the test framework or of this repository resolves to its declaration', () => {
    const packages = packageNames()
    expect(describeViolations(checkUnresolvedImports({ tests, bindings, packages }))).toEqual([])
  }, 60_000)

  it('resolves real imports of the repository to where they are declared', () => {
    const at = (path: string, text: string): number => {
      const offset = tests.find((test) => test.path === path)?.text.indexOf(text) ?? -1
      if (offset < 0) throw new Error(`${text} is not in ${path}`)
      return offset
    }
    const fields = 'packages/core/tests/config/fields.test.ts'
    const units = 'packages/server/tests/ops/units.workerd.test.ts'
    const declared = (origin: ReturnType<Bindings['origin']>, length: number) =>
      origin.kind === 'source' && origin.at !== undefined
        ? [origin.file, bindings.text(origin.file)?.slice(origin.at, origin.at + length)]
        : [origin.kind]
    expect(
      declared(bindings.origin(fields, at(fields, 'collectionSchemaVersion(blog)')), 23),
    ).toEqual(['packages/core/src/config/fields.ts', 'collectionSchemaVersion'])
    expect(declared(bindings.origin(units, at(units, 'firstSectionIds')), 15)).toEqual([
      'packages/core/src/sections/match.ts',
      'firstSectionIds',
    ])
    expect(bindings.origin(fields, at(fields, 'expect(await'))).toMatchObject({
      kind: 'module',
      module: 'vitest',
      name: 'expect',
    })
    expect(bindings.origin(units, at(units, 'expect('))).toMatchObject({
      kind: 'module',
      module: 'vitest',
      name: 'expect',
    })
  })
})

describe('self-test: the guard fails on a bad fixture', () => {
  const IMPORT = "import { describe, expect, it, afterEach, beforeEach, vi } from 'vite-plus/test'"

  describe('weak assertions', () => {
    const weak = (...lines: string[]) => checkWeakAssertions(fixture([IMPORT, ...lines]))
    const lines = (...lines: string[]) =>
      weak(...lines).map((violation) => violation.message.split(',')[0])

    it('reports a test whose only assertions hold for almost any value', () => {
      expect(
        weak(
          "it('makes a slug', () => {",
          "  expect(slug('A b')).toBeDefined()",
          "  expect(slug('C')).not.toBeNull()",
          '})',
        ),
      ).toEqual([
        {
          rule: 'test-bar/weak-assertion',
          file: PATH,
          message:
            'line 2, "makes a slug": its only assertions are toBeDefined(), not.toBeNull(), which hold for almost any value: assert the exact value the code must produce',
        },
      ])
    })

    it('reports every weak form, with modifiers', () => {
      const forms = [
        'expect(a).toBeDefined()',
        'expect(a).toBeTruthy()',
        'expect(a).toBeFalsy()',
        'expect(a).not.toBeNull()',
        'expect(a).not.toBeUndefined()',
        'expect(a).not.toBeTruthy()',
        'expect(a).not.toBeFalsy()',
        'expect(spy).toHaveBeenCalled()',
        'await expect(p).resolves.toBeDefined()',
        'expect.soft(a).toBeTruthy()',
      ]
      for (const form of forms) {
        expect(weak(`it('a', async () => { ${form} })`), form).toHaveLength(1)
      }
    })

    it('resolves expect and the test functions through their bindings, not their names', () => {
      expect(
        checkWeakAssertions(
          fixture([
            "import { expect as check, test as spec } from 'vite-plus/test'",
            "spec('a', () => { check(a).toBeDefined() })",
            "spec('b', () => { check(a).toBe(1) })",
          ]),
        ).map((violation) => violation.message.split(':')[0]),
      ).toEqual(['line 2, "a"'])
      expect(
        checkWeakAssertions(
          fixture([
            "import { expect, test } from 'vite-plus/test'",
            'const local = test.extend({})',
            'const nested = local',
            "nested('a', () => { expect(a).toBeDefined() })",
          ]),
        ).map((violation) => violation.message.split(':')[0]),
      ).toEqual(['line 4, "a"'])
      expect(
        checkWeakAssertions(
          fixture([
            "import { it } from 'vite-plus/test'",
            'const expect = (value: unknown) => ({ toBeDefined: () => value })',
            "it('a', () => { expect(a).toBeDefined() })",
          ]),
        ),
      ).toEqual([])
    })

    it('resolves expect through the test context, a local alias, a namespace and a renamed re-export', () => {
      expect(
        checkWeakAssertions(
          fixture([
            "import * as plus from 'vite-plus/test'",
            "import * as vitest from 'vitest'",
            "import { check, spec } from './support/framework.ts'",
            'const assertThat = plus.expect',
            "plus.it('a', ({ expect }) => { expect(r).toBeTruthy() })",
            "plus.test('b', () => { assertThat(r).toBeDefined() })",
            "vitest.it('c', () => { vitest.expect(r).toBeDefined() })",
            "spec('d', () => { check(r).toBeDefined() })",
            "spec('e', ({ expect }) => { expect(r).toBe(1) })",
            "spec('f', () => { assertThat(r).toBe(1); check(r).toBeDefined() })",
          ]),
        ).map((violation) => violation.message.split(':')[0]),
      ).toEqual(['line 5, "a"', 'line 6, "b"', 'line 7, "c"', 'line 8, "d"'])
    })

    it('follows a test body given by name, and tagged-template tables', () => {
      expect(
        lines(
          'function run() { expect(a).toBeDefined() }',
          'const exact = () => { expect(a).toBe(1) }',
          "it('a', run)",
          "it('b', exact)",
          'it.each`',
          '  value',
          '  ${1}',
          "`('c $value', ({ value }) => { expect(value).toBeTruthy() })",
        ),
      ).toEqual(['line 4', 'line 6'])
    })

    it('reports a weak assertion in a helper of any name, of this file or imported', () => {
      expect(
        lines(
          "import { exists, exact } from './support/checks.ts'",
          'function expectValid(value: unknown) { expect(value).toBeTruthy() }',
          "it('a', () => { expectValid(a) })",
          "it('b', () => { exists(a) })",
          "it('c', () => { exists(a); exact(a) })",
        ),
      ).toEqual(['line 4', 'line 5'])
    })

    it('counts only what runs: an uncalled function does not hide a weak assertion', () => {
      expect(
        lines(
          "it('a', () => { expect(a).toBeDefined(); const never = () => { expect(a).toBe(1) } })",
          "it('b', () => { expect(a).toBeDefined(); const then = () => { expect(a).toBe(1) }; then() })",
          "it('c', () => { expect(a).toBeDefined(); [a].forEach((item) => { expect(item).toBe(1) }) })",
          "it('d', () => { expect(a).toBeDefined(); const never = () => { exact(a) } })",
          "it('e', () => { expect(a).toBeDefined(); void exact })",
          "it('f', () => { expect(a).toBeDefined(); [a].forEach(exact) })",
          'function exact(value: unknown) { expect(value).toBe(1) }',
        ),
      ).toEqual(['line 2', 'line 5', 'line 6'])
    })

    it('judges a test by its own assertions, and one with none by the hooks around it', () => {
      expect(
        weak(
          "describe('d', () => {",
          '  afterEach(() => { expect(store.size).toBe(0) })',
          "  it('a', () => { expect(a).toBeDefined() })",
          "  it('b', () => { run(a) })",
          '})',
          "describe('e', () => {",
          '  beforeEach(() => { expect(a).toBeDefined() })',
          "  it('c', () => { run(a) })",
          '})',
          "it('f', () => { run(a) })",
        ).map((violation) => violation.message.split(' which')[0]),
      ).toEqual([
        'line 4, "a": its only assertions are toBeDefined(),',
        'line 9, "c": its only assertions, all in the hooks around it, are toBeDefined(),',
      ])
    })

    it('accepts a weak assertion next to an exact one, or next to an assert', () => {
      expect(
        weak(
          "import { assert, expectTypeOf } from 'vitest'",
          "import { strict } from 'node:assert'",
          "it('a', () => { expect(a).toBeDefined(); expect(a.id).toBe('x') })",
          "it('b', () => { expect(spy).not.toHaveBeenCalled() })",
          "it('c', () => { expect(a).not.toBeDefined() })",
          "it('d', () => { expect(spy).toHaveBeenCalledWith(1) })",
          "it('e', () => { expect(a).toBeTruthy(); assert.equal(a, 1) })",
          "it('f', () => { expect(a).toBeTruthy(); strict.equal(a, 1) })",
          "it('g', () => { expect(a).toBeTruthy(); expectTypeOf(a).toEqualTypeOf<number>() })",
          "it('h', () => { run() })",
          "describe('i', () => { expect(a).toBeDefined() })",
        ),
      ).toEqual([])
    })
  })

  describe('derived expected values', () => {
    const SOURCES = [
      "import { slug, normalize } from '../src/slug.ts'",
      "import { render } from '../src/text.ts'",
    ]
    const derived = (lines: string[], allowed: string[] = []) =>
      checkDerivedExpected({ ...fixture([IMPORT, ...SOURCES, ...lines]), allowed })
    const lines = (...lines: string[]) =>
      derived(lines).map((violation) => violation.message.split(':')[0])

    it('reports an expected value computed by a function of the code under test', () => {
      expect(derived(["it('a', () => { expect(render('A b')).toBe(slug('A b')) })"])).toEqual([
        {
          rule: 'test-bar/derived-expected',
          file: PATH,
          message:
            "line 4: the expected value slug('A b') is computed by slug, of the code under test, the way the code computes it: write a literal or a worked example",
        },
      ])
    })

    it('finds the code under test through any file name, a workspace package and a barrel', () => {
      const callees = (...lines: string[]) =>
        checkDerivedExpected({ ...fixture([IMPORT, ...lines]), allowed: [] }).map(
          (violation) => violation.message.split(' is computed by ')[1]?.split(',')[0],
        )
      expect(
        callees(
          "import { normalize } from '../src/slug.ts'",
          "import * as texts from '../src/text.ts'",
          "import { slugOf } from '../src/barrel.ts'",
          "import { generationHash } from '@hollware/core'",
          "it('a', async () => { expect(f(x)).toBe(normalize(x)) })",
          "it('b', async () => { expect(f(x)).toBe(texts.render(x)) })",
          "it('c', async () => { expect(f(x)).toBe(slugOf(x)) })",
          "it('d', async () => { expect(f(x)).toBe(await generationHash([])) })",
        ),
      ).toEqual(['normalize', 'texts.render', 'slugOf', 'generationHash'])
    })

    it('reports a derived value nested in an object, an array, a template or a member', () => {
      expect(
        lines(
          "it('a', () => { expect(f(x)).toEqual({ slug: slug(x), id: 1 }) })",
          "it('b', () => { expect(f(x)).toEqual([1, slug(x)]) })",
          "it('c', () => { expect(f(x)).toBe(`/${slug(x)}/`) })",
          "it('d', () => { expect(f(x)).toBe(render(x).trim()) })",
          "it('e', () => { expect(f(x)).toBe(render(x).length) })",
        ),
      ).toEqual(['line 4', 'line 5', 'line 6', 'line 7', 'line 8'])
    })

    it('follows the variable a test declares, by scope and not by name, in either order', () => {
      const first = [
        "it('a', () => { const want = 'a-b'; expect(render('A b')).toBe(want) })",
        "it('b', () => { const want = normalize('x'); expect(render('x')).toEqual(want) })",
      ]
      expect(lines(...first)).toEqual(['line 5'])
      expect(lines(...first.toReversed())).toEqual(['line 4'])
    })

    it('follows aliases, the length or size of a value, the wrappers around it and the support helpers a test calls', () => {
      expect(
        derived([
          "import { expectPage } from './support/pages.ts'",
          "it('a', () => { const want = slug(x); expect(render(x).length).toBe(want.length) })",
          "it('b', () => { expect(render(x)).toBe(String(slug(x))) })",
          "it('c', () => { const want = slug(x); expect(want.length).toBe(3); expect(render(x)).toBe(want) })",
          "it('d', () => { const made = slug(x); const want = made; expect(render(x)).toEqual([want]) })",
          "it('e', () => { expectPage(x) })",
          "it('f', () => { const want = slug(x); expect(want.length).toBe(3); expect(render(x).length).toBe(want.length) })",
        ]).map((violation) => `${violation.file} ${violation.message.split(':')[0]}`),
      ).toEqual([
        `${PATH} line 5`,
        `${PATH} line 6`,
        `${PATH} line 7`,
        `${PATH} line 8`,
        'packages/core/tests/support/pages.ts line 4',
      ])
    })

    it('takes a value as verified only when what it was checked against is no derived value', () => {
      expect(
        lines(
          "it('a', () => { const one = slug(x); expect(one).toBe(normalize(x)); expect(render(x)).toBe(one) })",
        ),
      ).toEqual(['line 4', 'line 4'])
    })

    it('reports an expected value that is the actual one, by equality only and by syntax', () => {
      expect(derived(["it('a', () => { expect(value).toEqual(value) })"])).toEqual([
        {
          rule: 'test-bar/derived-expected',
          file: PATH,
          message:
            'line 4: expects value to equal itself, which no change of the code can fail: write the value it must be',
        },
      ])
      expect(
        lines(
          "it('a', () => { expect(value).toEqual(( value )) })",
          "it('b', () => { expect(list).toContain(list) })",
          "it('c', () => { expect('a b').toBe('ab') })",
          "it('d', () => { const same = value; const again = same; expect(value).toEqual(again) })",
          "it('e', async () => { expect(await value).toEqual(value) })",
          "it('f', () => { let held = value; held = other; expect(value).toEqual(held) })",
          "it('g', () => { let current = 'abc'; const before = current; current = f(current); expect(current).toBe(before) })",
        ),
      ).toEqual(['line 4', 'line 7'])
    })

    it('accepts literals, relations, determinism, round trips, values verified or passed in, and support helpers', () => {
      expect(
        derived([
          "import { sample } from './support/checks.ts'",
          "it('a', () => { expect(slug('A b')).toBe('a-b') })",
          "it('b', () => { expect(slug('A b')).toBe(slug('a  b')) })",
          "it('c', async () => { expect(await slug(x)).toBe(await slug(x)) })",
          "it('d', () => { const out = slug(x); expect(normalize(out)).toEqual(out) })",
          "it('e', () => { expect(render(x)).toBe(sample(x)) })",
          "it('f', () => { expect(render(x)).not.toBe(slug(x)) })",
          "it('g', () => { expect(render(x)).toBeGreaterThan(slug(x)) })",
          "it('h', () => { const one = slug(x); expect(one).toBe('x'); expect(render(x)).toBe(one) })",
          "it('i', () => { const id = slug(x); const page = render(id); expect(page).toBe(id) })",
          "it('j', () => { const made = slug(x); expect(render(x)).toBe(made.id) })",
          "it('k', () => { const id = slug(x); const page = render({ id }); expect(page).toEqual(id) })",
          "it('l', () => { const want = slug(x); expect(want.length).toBe(3); expect(render(x).length).toBe(want.length) })",
        ]),
      ).toEqual([])
    })

    it('allows as many derived values as an entry counts, in its test and for its callee only', () => {
      const twice = [
        "import { slugOf } from '../src/barrel.ts'",
        "it('a', () => { expect(render(x)).toBe(slug(x)); expect(render(y)).toBe(slugOf(y)) })",
        "it('b', () => { expect(render(x)).toBe(slug(x)) })",
      ]
      const key = `${PATH} > a > slug`
      expect(lines(...twice)).toEqual(['line 5', 'line 5', 'line 6'])
      expect(lines(...twice.slice(0, 2))).toEqual(['line 5', 'line 5'])
      expect(derived(twice.slice(0, 2), [`${key} ×2`])).toEqual([])
      expect(
        derived(twice, [`${key} ×2`]).map((violation) => violation.message.split(':')[0]),
      ).toEqual(['line 6'])
      expect(
        derived(twice, [`${key} ×1`]).map((violation) => violation.message.split(':')[0]),
      ).toEqual(['line 5', 'line 6'])
      expect(derived(twice.slice(0, 2), [`${key} ×3`])).toEqual([
        {
          rule: 'test-bar/stale-exception',
          file: 'tests/guards/exceptions.ts',
          message: `DERIVED_EXPECTED: ${key} derives 2 expected values, not 3: lower its count to 2, so the list only shrinks`,
        },
      ])
      expect(derived(["it('a', () => { expect(render(x)).toBe('x') })"], [`${key} ×1`])).toEqual([
        {
          rule: 'test-bar/stale-exception',
          file: 'tests/guards/exceptions.ts',
          message: `DERIVED_EXPECTED: ${key} no longer derives an expected value: remove it, so the list only shrinks`,
        },
      ])
    })

    it('reports an entry with no test, callee or count, and an entry listed twice', () => {
      const one = ["it('a', () => { expect(render(x)).toBe(slug(x)) })"]
      const key = `${PATH} > a > slug`
      expect(
        derived(one, [`${PATH}#slug ×1`, `${key} ×1`, `${key} ×1`]).map(
          (violation) => violation.message,
        ),
      ).toEqual([
        `DERIVED_EXPECTED: ${PATH}#slug ×1 does not name its test and callee, or how many expected values it allows: write it as "<file> > <test> > <callee> ×<count>"`,
        `DERIVED_EXPECTED: ${key} is listed twice: keep one entry, with the count of both`,
      ])
      expect(derived([], [key]).map((violation) => violation.rule)).toEqual([
        'test-bar/stale-exception',
      ])
    })
  })

  describe('mocks of modules of this repository', () => {
    const mocks = (...lines: string[]) =>
      checkOwnMocks({ ...fixture(lines), packages: ['@hollware/core', 'hollware'] })
    const heads = (...lines: string[]) =>
      mocks(...lines).map(
        (violation) => `${violation.file} ${violation.message.split(' replaces')[0]}`,
      )

    it('reports a mock of a relative path or a workspace package', () => {
      expect(mocks(IMPORT, "vi.mock('../src/slug.ts', () => ({ slug: () => 'x' }))")).toEqual([
        {
          rule: 'test-bar/own-mock',
          file: PATH,
          message:
            "line 2: vi.mock('../src/slug.ts') replaces a module of this repository: mock only what you don't own, and run your own code for real",
        },
      ])
      expect(
        heads(
          IMPORT,
          "vi.doMock('@hollware/core')",
          "vi.mock('@hollware/core/webhooks')",
          "vi.mock(import('./x.ts'))",
          'vi.mock(`hollware`)',
          "vi.mock('#internal')",
        ),
      ).toEqual([
        `${PATH} line 2: vi.doMock('@hollware/core')`,
        `${PATH} line 3: vi.mock('@hollware/core/webhooks')`,
        `${PATH} line 4: vi.mock('./x.ts')`,
        `${PATH} line 5: vi.mock('hollware')`,
        `${PATH} line 6: vi.mock('#internal')`,
      ])
    })

    it('resolves vi through its binding, and reads the support files a test imports', () => {
      expect(
        heads(
          "import { vi as mocks } from 'vitest'",
          "import { replace } from './support/checks.ts'",
          "mocks.mock('../src/slug.ts')",
        ),
      ).toEqual([
        `${PATH} line 3: mocks.mock('../src/slug.ts')`,
        "packages/core/tests/support/checks.ts line 5: vi.doMock('../../src/slug.ts')",
      ])
    })

    it('reports a spy that replaces what a module of this repository holds, however it is imported', () => {
      expect(
        mocks(IMPORT, "import * as slugs from '../src/slug.ts'", "vi.spyOn(slugs, 'slug')"),
      ).toEqual([
        {
          rule: 'test-bar/own-mock',
          file: PATH,
          message:
            "line 3: vi.spyOn(slugs, …) replaces what packages/core/src/slug.ts, a module of this repository, holds: mock only what you don't own, and run your own code for real",
        },
      ])
      expect(
        heads(
          IMPORT,
          "import { store } from '../src/store.ts'",
          "import base from '../src/store.ts'",
          "vi.spyOn(store, 'get')",
          "vi.spyOn(base, 'get')",
        ),
      ).toEqual([`${PATH} line 4: vi.spyOn(store, …)`, `${PATH} line 5: vi.spyOn(base, …)`])
    })

    it('follows a side-effect import, a path held in a constant, an alias and a dynamic import', () => {
      expect(
        heads(
          IMPORT,
          "import './support/install-mocks.ts'",
          "import { store } from '../src/store.ts'",
          "const path = '../src/slug.ts'",
          'vi.doMock(path)',
          'const copy = store',
          "vi.spyOn(copy, 'get')",
          "const mod = await import('../src/text.ts')",
          "vi.spyOn(mod, 'render')",
          "const { store: held } = await import('../src/store.ts')",
          "vi.spyOn(held, 'get')",
        ),
      ).toEqual([
        `${PATH} line 5: vi.doMock('../src/slug.ts')`,
        `${PATH} line 7: vi.spyOn(copy, …)`,
        `${PATH} line 9: vi.spyOn(mod, …)`,
        `${PATH} line 11: vi.spyOn(held, …)`,
        "packages/core/tests/support/install-mocks.ts line 2: vi.mock('../../src/store.ts')",
      ])
    })

    it('accepts mocks of what this repository does not own, spies on globals and locals, and unmocks', () => {
      expect(
        mocks(
          IMPORT,
          "import * as nitro from 'nitropack/runtime'",
          "vi.mock('nitropack/runtime', () => ({}))",
          "vi.mock('nuxt/app')",
          "vi.mock('@hollware/coreless')",
          "vi.unmock('../src/slug.ts')",
          "vi.doUnmock('@hollware/core')",
          "vi.spyOn(nitro, 'useRuntimeConfig')",
          "vi.spyOn(globalThis, 'fetch')",
          "vi.spyOn(console, 'error')",
          'const local = { get: () => 1 }',
          "vi.spyOn(local, 'get')",
          'const alias = local',
          "vi.spyOn(alias, 'get')",
          "const external = await import('nitropack/runtime')",
          "vi.spyOn(external, 'useRuntimeConfig')",
        ),
      ).toEqual([])
    })
  })

  describe('imports the checker cannot resolve', () => {
    it('reports an import of the test framework or of this repository that resolves to nothing', () => {
      expect(
        checkUnresolvedImports({
          ...fixture([
            "import { expect, expectt } from 'vite-plus/test'",
            "import { slug, missing } from '../src/slug.ts'",
            "import { gone } from '../src/gone.ts'",
            "import { slugOf, render, base } from '../src/barrel.ts'",
            "import { check } from './support/framework.ts'",
            "import { useRuntimeConfig } from 'nitropack/runtime'",
            "import styles from './page.css'",
          ]),
          packages: ['@hollware/core'],
        }),
      ).toEqual([
        {
          rule: 'test-bar/unresolved-import',
          file: PATH,
          message:
            "line 1: expectt of 'vite-plus/test' resolves to nothing the TypeScript checker knows, so the test bar would read it as a global: fix the import, or the resolver",
        },
        {
          rule: 'test-bar/unresolved-import',
          file: PATH,
          message:
            "line 2: missing of '../src/slug.ts' resolves to nothing the TypeScript checker knows, so the test bar would read it as a global: fix the import, or the resolver",
        },
        {
          rule: 'test-bar/unresolved-import',
          file: PATH,
          message:
            "line 3: gone of '../src/gone.ts' resolves to nothing the TypeScript checker knows, so the test bar would read it as a global: fix the import, or the resolver",
        },
      ])
    })

    it('resolves a renamed, a starred and a default re-export to the declaration', () => {
      const { bindings } = fixture([
        "import { slugOf, render, base } from '../src/barrel.ts'",
        "import { check, spec } from './support/framework.ts'",
      ])
      const origins = [9, 17, 25, 65, 72].map((at) => bindings.origin(PATH, at))
      expect(origins).toEqual([
        { kind: 'source', file: 'packages/core/src/slug.ts', at: 16 },
        { kind: 'source', file: 'packages/core/src/text.ts', at: 16 },
        { kind: 'source', file: 'packages/core/src/store.ts', at: 13 },
        expect.objectContaining({ kind: 'module', name: 'expect' }),
        expect.objectContaining({ kind: 'module', name: 'it' }),
      ])
    })
  })
})
