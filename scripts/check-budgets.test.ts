import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import {
  checkAdmin,
  checkBudgets,
  checkRun,
  checkStartup,
  chunkCycles,
  earlyReads,
  gzipBytes,
  measureAdmin,
  measureBuild,
  median,
  packageOfSource,
  parseBudgets,
  parseStartupActive,
  type Budgets,
  type Measurement,
  type ModuleSize,
} from './check-budgets.ts'

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'check-budgets-test-'))
})

afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

function write(path: string, text: string): void {
  mkdirSync(dirname(join(directory, path)), { recursive: true })
  writeFileSync(join(directory, path), text)
}

const BUDGETS: Budgets = {
  main: { gzipKiB: 250, reason: 'The main module is evaluated at every cold start.' },
  total: { gzipKiB: 400, reason: 'Every module is uploaded.' },
  adminEntry: { gzipKiB: 200, reason: 'A browser reads it before the first screen.' },
  admin: { gzipKiB: 900, reason: 'Every project uploads it.' },
  startup: { ms: 30, reason: 'Every cold start pays it.' },
  lazyPackages: {
    packages: ['comark', '@comark/html'],
    reason: 'Both load when the first Markdown arrives.',
  },
  lazySources: {
    files: ['packages/server/src/db/writes.ts'],
    reason: 'A read never writes.',
  },
}

const KIB = 1024

const WRITES = '/repo/packages/server/src/db/writes.ts'

function module(
  file: string,
  startup: boolean,
  packages: string[] = [],
  sources: string[] = [],
  imports: string[] = [],
): ModuleSize {
  return { file, bytes: 0, gzipBytes: 0, startup, packages, sources, imports }
}

function measurement(
  startupGzipBytes: number,
  totalGzipBytes: number,
  modules: ModuleSize[],
): Measurement {
  return { main: 'index.js', modules, earlyReads: [], startupGzipBytes, totalGzipBytes }
}

const PLACED = [
  module('index.js', true, ['hono', 'zod']),
  module('assets/a.js', false, ['comark']),
  module('assets/b.js', false, ['@comark/html'], [WRITES]),
]

describe('budgets.json', () => {
  it('holds the ceilings that were fixed before the first measurement', () => {
    const budgets = parseBudgets(
      readFileSync(join(import.meta.dirname, '..', 'budgets.json'), 'utf8'),
    )

    expect(budgets.main.gzipKiB).toBe(128)
    expect(budgets.total.gzipKiB).toBe(565)
    expect(budgets.adminEntry.gzipKiB).toBe(227)
    expect(budgets.admin.gzipKiB).toBe(1012)
    expect(budgets.startup.ms).toBe(50)
    expect(budgets.lazyPackages.packages).toEqual([
      'comark',
      '@levischuck/tiny-cbor',
      '@modelcontextprotocol/server',
      '@cloudflare/workers-oauth-provider',
      'hono',
      '@cfworker/json-schema',
    ])
    expect(budgets.lazySources.files).toEqual([
      'packages/server/src/ops/index.ts',
      'packages/server/src/ops/redirects.ts',
      'packages/server/src/ops/search.ts',
      'packages/server/src/db/events.ts',
      'packages/server/src/semantic/cloudflare.ts',
      'packages/server/src/media/cloudflare.ts',
      'packages/server/src/ops/publish.ts',
      'packages/server/src/rpc/ops-calls.ts',
      'packages/server/src/cron.ts',
      'packages/server/src/db/writes.ts',
      'packages/server/src/db/reviews.ts',
      'packages/server/src/db/releases.ts',
      'packages/server/src/db/schedules.ts',
      'packages/server/src/db/activations.ts',
      'packages/core/src/sections/split.ts',
      'packages/core/src/sections/match.ts',
      'packages/core/src/sections/revision.ts',
      'packages/server/src/ops/receipts.ts',
      'packages/server/src/site/stamp.ts',
      'packages/server/src/db/operations.ts',
      'packages/core/src/operations/specs.ts',
      'packages/core/src/merge/merge.ts',
      'packages/server/src/ops/rebase.ts',
      'packages/server/src/ops/dependencies.ts',
      'packages/server/src/ops/parts.ts',
      'packages/server/src/db/indexed.ts',
      'packages/server/src/ops/where.ts',
      'packages/server/src/derived/field-index.ts',
      'packages/server/src/ops/versions.ts',
      'packages/server/src/ops/alternates.ts',
      'packages/server/src/db/alternates.ts',
      'packages/server/src/ops/content-versions.ts',
      'packages/server/src/versions/copy.ts',
      'packages/server/src/ops/promotion.ts',
      'packages/server/src/db/definitions.ts',
      'packages/server/src/ops/content-version-delete.ts',
      'packages/server/src/ops/content-version-compare.ts',
      'packages/server/src/versions/compare.ts',
      'packages/server/src/ops/port.ts',
      'packages/server/src/ops/port-plan.ts',
      'packages/server/src/versions/port.ts',
      'packages/server/src/ops/menus.ts',
      'packages/server/src/db/menu-targets.ts',
      'packages/core/src/menus/stored.ts',
      'packages/core/src/menus/tree.ts',
      'packages/server/src/ops/menu-read.ts',
      'packages/server/src/ops/asset-usages.ts',
      'packages/server/src/db/asset-usages.ts',
      'packages/server/src/ops/assets.ts',
      'packages/server/src/ops/fallbacks.ts',
      'packages/server/src/db/fallbacks.ts',
      'packages/server/src/ops/translation-source.ts',
      'packages/server/src/ops/translation-compare.ts',
      'packages/server/src/db/translation-states.ts',
      'packages/server/src/boundary.ts',
      'packages/server/src/bounded.ts',
      'packages/server/src/db/refusals.ts',
      'packages/server/src/db/grants.ts',
      'packages/server/src/ops/grants.ts',
      'packages/server/src/http/grants-api.ts',
      'packages/server/src/ops/candidate.ts',
      'packages/server/src/ops/rollback-check.ts',
      'packages/server/src/ops/recipes.ts',
      'packages/server/src/db/recipes.ts',
      'packages/server/src/ops/layout-read.ts',
      'packages/core/src/recipes/stored.ts',
      'packages/server/src/ops/evidence.ts',
      'packages/server/src/db/evidence.ts',
      'packages/server/src/mcp/compact/server.ts',
      'packages/server/src/mcp/compact/tools.ts',
      'packages/server/src/mcp/compact/specs.ts',
      'packages/server/src/ops/batches.ts',
      'packages/server/src/site/jobs.ts',
      'packages/server/src/ops/cancel.ts',
      'packages/server/src/mcp/tasks.ts',
      'packages/server/src/ops/blocks.ts',
      'packages/server/src/ops/block-types.ts',
      'packages/server/src/ops/block-migrations.ts',
      'packages/server/src/db/block-reads.ts',
      'packages/server/src/derived/blocks.ts',
      'packages/core/src/blocks/stored.ts',
      'packages/core/src/blocks/instances.ts',
      'packages/core/src/blocks/placement.ts',
      'packages/core/src/blocks/outline.ts',
      'packages/core/src/blocks/match.ts',
      'packages/server/src/identity/webauthn.ts',
    ])
  })

  it.each([
    [
      'a missing ceiling',
      {
        total: BUDGETS.total,
        startup: BUDGETS.startup,
        lazyPackages: BUDGETS.lazyPackages,
        lazySources: BUDGETS.lazySources,
      },
      '"main"',
    ],
    ['a ceiling of zero', { ...BUDGETS, main: { gzipKiB: 0, reason: 'x' } }, '"main"'],
    [
      'a ceiling that is not a number',
      { ...BUDGETS, total: { gzipKiB: '400', reason: 'x' } },
      '"total"',
    ],
    ['a ceiling without its reason', { ...BUDGETS, main: { gzipKiB: 250, reason: ' ' } }, '"main"'],
    [
      'no lazy package',
      { ...BUDGETS, lazyPackages: { packages: [], reason: 'x' } },
      '"lazyPackages"',
    ],
    ['no startup ceiling', { ...BUDGETS, startup: undefined }, '"startup"'],
    ['a startup ceiling of zero', { ...BUDGETS, startup: { ms: 0, reason: 'x' } }, '"startup"'],
    [
      'a lazy source that is not a path',
      { ...BUDGETS, lazySources: { files: [''], reason: 'x' } },
      '"lazySources"',
    ],
  ])('refuses %s', (_name, json, mentions) => {
    expect(() => parseBudgets(JSON.stringify(json))).toThrow(mentions)
  })
})

describe('checkStartup', () => {
  it('passes a median at the ceiling', () => {
    expect(checkStartup([31, 29, 30, 50, 12], BUDGETS)).toEqual([])
  })

  it('fails a median over the ceiling, however fast one run was', () => {
    expect(checkStartup([30.1, 12, 31, 30.4, 40], BUDGETS)).toEqual([
      {
        rule: 'startup-ceiling',
        message:
          'startup takes 30.4 ms, the median of 5 runs of wrangler check startup, over the ceiling of 30 ms in budgets.json. Every cold start pays it. Evaluate less when the Worker loads; raising the ceiling says why in its reason.',
      },
    ])
  })
})

describe('checkRun', () => {
  it('fails a run whose sizes pass but whose startup is over its ceiling', () => {
    expect(
      checkRun(measurement(250 * KIB, 400 * KIB, PLACED), [31, 31, 31], BUDGETS).map(
        (violation) => violation.rule,
      ),
    ).toEqual(['startup-ceiling'])
  })

  it('fails a run over its sizes when startup was not measured', () => {
    expect(
      checkRun(measurement(250 * KIB + 1, 400 * KIB, PLACED), null, BUDGETS).map(
        (violation) => violation.rule,
      ),
    ).toEqual(['main-ceiling'])
  })
})

describe('checkBudgets', () => {
  it('passes a build exactly at its ceilings', () => {
    expect(checkBudgets(measurement(250 * KIB, 400 * KIB, PLACED), BUDGETS)).toEqual([])
  })

  it('fails the main module one byte over its ceiling, with what the ceiling is for', () => {
    const violations = checkBudgets(measurement(250 * KIB + 1, 300 * KIB, PLACED), BUDGETS)

    expect(violations).toEqual([
      {
        rule: 'main-ceiling',
        message:
          'the main module and what it imports at startup is 250.00 KiB gzipped, over the ceiling of 250 KiB in budgets.json. The main module is evaluated at every cold start. Make the build smaller; raising a ceiling says why in its reason.',
      },
    ])
  })

  it('fails all the modules together one byte over their ceiling', () => {
    const violations = checkBudgets(measurement(100 * KIB, 400 * KIB + 1, PLACED), BUDGETS)

    expect(violations.map((violation) => violation.rule)).toEqual(['total-ceiling'])
    expect(violations[0]?.message).toContain('all the modules together is 400.00 KiB gzipped')
  })

  it('reports both ceilings when both are broken', () => {
    const violations = checkBudgets(measurement(300 * KIB, 500 * KIB, PLACED), BUDGETS)

    expect(violations.map((violation) => violation.rule)).toEqual(['main-ceiling', 'total-ceiling'])
  })

  it('fails a package that sits in a startup module, and names the module', () => {
    const modules = [
      module('index.js', true, ['hono', 'comark']),
      module('assets/a.js', false, ['comark']),
      module('assets/b.js', false, ['@comark/html'], [WRITES]),
    ]

    const violations = checkBudgets(measurement(1, 1, modules), BUDGETS)

    expect(violations).toEqual([
      {
        rule: 'not-lazy',
        message:
          'comark is in the startup modules (index.js), so every cold start evaluates it. Both load when the first Markdown arrives.',
      },
    ])
  })

  it('fails a package that a statically imported chunk brings into startup', () => {
    const modules = [
      module('index.js', true),
      module('assets/shared.js', true, ['@comark/html']),
      module('assets/a.js', false, ['comark'], [WRITES]),
    ]

    const violations = checkBudgets(measurement(1, 1, modules), BUDGETS)

    expect(
      violations.map((violation) => `${violation.rule} ${violation.message.split(' ')[0]}`),
    ).toEqual(['not-lazy @comark/html'])
  })

  it('fails a lazy package that is in no module, so that it cannot pass by leaving', () => {
    const modules = [
      module('index.js', true, ['hono']),
      module('assets/a.js', false, ['comark'], [WRITES]),
    ]

    const violations = checkBudgets(measurement(1, 1, modules), BUDGETS)

    expect(violations).toEqual([
      {
        rule: 'no-lazy-chunk',
        message:
          '@comark/html is in no module of the build, so nothing shows that it stays lazy: if it left the Worker, remove it from lazyPackages in budgets.json',
      },
    ])
  })

  it('fails a source of Hollware that sits in a startup module, and names the module', () => {
    const modules = [
      module('index.js', true, ['hono']),
      module('assets/shared.js', true, [], ['/repo/packages/server/src/db/reads.ts', WRITES]),
      module('assets/a.js', false, ['comark']),
      module('assets/b.js', false, ['@comark/html']),
    ]

    const violations = checkBudgets(measurement(1, 1, modules), BUDGETS)

    expect(violations).toEqual([
      {
        rule: 'not-lazy',
        message:
          'packages/server/src/db/writes.ts is in the startup modules (assets/shared.js), so every cold start evaluates it. A read never writes.',
      },
    ])
  })

  it('places a source by its whole path from the root, not by its name alone', () => {
    const modules = [
      module('index.js', true, ['hono'], ['/repo/packages/core/src/db/writes.ts']),
      module('assets/a.js', false, ['comark']),
      module('assets/b.js', false, ['@comark/html'], [WRITES]),
    ]

    expect(checkBudgets(measurement(1, 1, modules), BUDGETS)).toEqual([])
  })

  it('fails a lazy source that is in no module, so that it cannot pass by leaving', () => {
    const modules = [
      module('index.js', true, ['hono']),
      module('assets/a.js', false, ['comark']),
      module('assets/b.js', false, ['@comark/html'], ['/repo/packages/server/src/db/reads.ts']),
    ]

    const violations = checkBudgets(measurement(1, 1, modules), BUDGETS)

    expect(violations).toEqual([
      {
        rule: 'no-lazy-chunk',
        message:
          'packages/server/src/db/writes.ts is in no module of the build, so nothing shows that it stays lazy: if it left the Worker, remove it from lazySources in budgets.json',
      },
    ])
  })

  it('says so when the build has no source maps to place the packages with', () => {
    const modules = [module('index.js', true), module('assets/a.js', false)]

    const violations = checkBudgets(measurement(1, 1, modules), BUDGETS)

    expect(violations.map((violation) => violation.message)).toEqual([
      'the build has no source maps, so comark cannot be placed: build with --sourcemap hidden',
      'the build has no source maps, so @comark/html cannot be placed: build with --sourcemap hidden',
      'the build has no source maps, so packages/server/src/db/writes.ts cannot be placed: build with --sourcemap hidden',
    ])
  })
})

function buildFixture(): void {
  write('wrangler.json', JSON.stringify({ main: 'index.js', no_bundle: true }))
  write(
    '.vite/manifest.json',
    JSON.stringify({
      'virtual:worker-entry': {
        file: 'index.js',
        isEntry: true,
        imports: ['_shared.js'],
        dynamicImports: ['_lazy.js', '../node_modules/comark/index.js'],
      },
      '_shared.js': { file: 'assets/shared.js', imports: ['_leaf.js'] },
      '_leaf.js': { file: 'assets/leaf.js' },
      '_lazy.js': { file: 'assets/lazy.js', imports: ['_shared.js'] },
    }),
  )
  write('index.js', '')
  write('assets/shared.js', '')
  write('assets/leaf.js', '')
  write('assets/lazy.js', 'x'.repeat(1000))
  write(
    'index.js.map',
    JSON.stringify({
      sources: [
        '../../../../node_modules/.pnpm/hono@5.0.0/node_modules/hono/dist/index.js',
        '../../src/index.ts',
      ],
    }),
  )
  write(
    'assets/lazy.js.map',
    JSON.stringify({
      sources: [
        '../../../../../node_modules/.pnpm/@comark+html@0.7.0/node_modules/@comark/html/dist/index.js',
        '../../../../../node_modules/.pnpm/comark@0.7.0/node_modules/comark/dist/index.js',
        '../../../../../node_modules/.pnpm/comark@0.7.0/node_modules/comark/dist/utils.js',
      ],
    }),
  )
  write('node_modules/left-pad/index.js', 'module.exports = 1')
}

describe('chunkCycles', () => {
  it('finds no cycle where every chunk imports only chunks that do not import it back', () => {
    expect(
      chunkCycles([
        module('index.js', true, [], [], ['a.js', 'b.js']),
        module('a.js', false, [], [], ['b.js']),
        module('b.js', false),
      ]),
    ).toEqual([])
  })

  it('finds each group of chunks that import each other, through any number of chunks', () => {
    expect(
      chunkCycles([
        module('index.js', true, [], [], ['c.js']),
        module('a.js', false, [], [], ['b.js']),
        module('b.js', false, [], [], ['a.js', 'd.js']),
        module('c.js', false, [], [], ['d.js']),
        module('d.js', false, [], [], ['e.js']),
        module('e.js', false, [], [], ['c.js', 'f.js']),
        module('f.js', false),
        module('g.js', false, [], [], ['g.js']),
      ]),
    ).toEqual([['a.js', 'b.js'], ['c.js', 'd.js', 'e.js'], ['g.js']])
  })

  it('fails a chunk that reads, while it is evaluated, what a chunk of its cycle sets', () => {
    const read = {
      file: 'assets/c.js',
      cycle: ['assets/c.js', 'assets/d.js'],
      names: ['b'],
      statement: 'var a={set_menu:b};',
    }
    expect(checkBudgets({ ...measurement(1, 1, PLACED), earlyReads: [read] }, BUDGETS)).toEqual([
      {
        rule: 'chunk-cycle',
        message:
          'assets/c.js reads b while it is evaluated, from chunks that import it back (assets/c.js, assets/d.js): whichever chunk an isolate loads first runs before the others have set what it reads, and the Worker answers 500 or a handler is undefined. Read them inside a function, not at the top level of a module: var a={set_menu:b};',
      },
    ])
  })

  it('reads the static imports of each chunk from the Vite manifest, not its dynamic ones', () => {
    buildFixture()
    expect(
      Object.fromEntries(measureBuild(directory).modules.map((m) => [m.file, m.imports])),
    ).toEqual({
      'assets/lazy.js': ['assets/shared.js'],
      'assets/leaf.js': [],
      'assets/shared.js': ['assets/leaf.js'],
      'index.js': ['assets/shared.js'],
    })
    write(
      '.vite/manifest.json',
      JSON.stringify({
        main: { file: 'index.js', isEntry: true, imports: ['shared'], dynamicImports: ['lazy'] },
        shared: { file: 'assets/shared.js', imports: ['leaf'] },
        leaf: { file: 'assets/leaf.js', imports: ['shared'] },
        lazy: { file: 'assets/lazy.js', imports: ['shared'] },
      }),
    )
    write('assets/shared.js', 'import{l as e}from"./leaf.js";var s={x:e};export{s};')
    write('assets/leaf.js', 'import{s as t}from"./shared.js";var l=1;export{l};')
    write('assets/lazy.js', 'import{s as t}from"./shared.js";var y=t.x;export{y};')
    expect(measureBuild(directory).earlyReads).toEqual([
      {
        file: 'assets/shared.js',
        cycle: ['assets/leaf.js', 'assets/shared.js'],
        names: ['e'],
        statement: 'var s={x:e};',
      },
    ])
  })
})

describe('earlyReads', () => {
  const chunks: Record<string, string> = {
    'a.js': [
      'import{h as t,s as m}from"./b.js";',
      'import{x as z}from"./c.js";',
      'var r={set_menu:m,get_menu:t,ok:z};',
      'var later=()=>m;',
      'function own(){return m}',
      'var go=()=>own();',
      'go();',
      'var name={m:1},key=z.m,label=`m`;',
      'export{r};',
    ].join('\n'),
    'b.js': [
      'import{r as a}from"./a.js";',
      'function h(){return a}',
      'var s=async()=>1,u=h();',
      'export{h,s};',
    ].join('\n'),
    'c.js': 'var x=1;export{x};',
  }
  const codeOf = (file: string) => chunks[file] ?? ''

  it('names each top-level statement that reads a binding of another chunk of its cycle, or calls code that does', () => {
    expect(
      earlyReads(['a.js', 'b.js'], codeOf).map(({ file, names, statement }) => [
        file,
        names,
        statement,
      ]),
    ).toEqual([
      ['a.js', ['m'], 'var r={set_menu:m,get_menu:t,ok:z};'],
      ['a.js', ['go()'], 'go();'],
      ['b.js', ['h()'], 'var s=async()=>1,u=h();'],
    ])
  })

  it('takes a chunk out of the cycle as safe to read, and a cycle of no reads as no read', () => {
    expect(earlyReads(['b.js', 'c.js'], codeOf)).toEqual([])
  })
  const ran = (
    statements: readonly string[],
    exported = 'var m=1;export{m};',
    shared = 'function e(e){return e()}function t(e){let t;return()=>t??=e()}function n(e){return()=>e.f()}function r(e){return e.f()}export{e as now,t as later,n as make,r as call};',
  ) => {
    const cycle: Record<string, string> = {
      'p.js': ['import{m}from"./q.js";', ...statements, 'export{p};'].join('\n'),
      'q.js': `import{p}from"./p.js";${exported}`,
      's.js': shared,
    }
    return earlyReads(['p.js', 'q.js'], (file) => cycle[file] ?? '').map(
      ({ file, names, statement }) => [file, names, statement],
    )
  }

  it.each([
    ['a function it calls on the spot', ['var p=(()=>m)();'], ['m'], 'var p=(()=>m)();'],
    [
      'a callback it hands to a call',
      ['var p=Object.fromEntries(X.map(k=>[k,m[k]]));'],
      ['m'],
      'var p=Object.fromEntries(X.map(k=>[k,m[k]]));',
    ],
    [
      'a method of a local object it calls',
      ['var o={f(){return m}};', 'var p=o.f();'],
      ['o.f()'],
      'var p=o.f();',
    ],
    [
      'a method of a parenthesized local object',
      ['var o=({f(){return m}});', 'var p=(o).f();'],
      ['o.f()'],
      'var p=(o).f();',
    ],
    [
      'a parenthesized method of a local object',
      ['var o={f(){return m}};', 'var p=(o.f)();'],
      ['o.f()'],
      'var p=(o.f)();',
    ],
    [
      'the constructor of a local class it makes',
      ['class C{constructor(){this.v=m}}', 'var p=new C();'],
      ['C()'],
      'var p=new C();',
    ],
    [
      'a field of a local class it makes',
      ['class C{v=m;g(){return m}}', 'var p=new C();'],
      ['C()'],
      'var p=new C();',
    ],
    [
      'a static method of a local class it calls',
      ['class C{static f(){return m}}', 'var p=C.f();'],
      ['C.f()'],
      'var p=C.f();',
    ],
    [
      'a local function that runs the callback it is handed',
      ['function now(load){return load()}', 'var p=now(()=>m);'],
      ['m'],
      'var p=now(()=>m);',
    ],
    [
      'a local function that runs the callback through a local function it calls',
      ['function now(f){const r=()=>f();return r()}', 'var p=now(()=>m);'],
      ['m'],
      'var p=now(()=>m);',
    ],
    [
      'a function of a chunk outside the cycle that runs the callback it is handed',
      ['import{now as l}from"./s.js";', 'var p=l(()=>m);'],
      ['m'],
      'var p=l(()=>m);',
    ],
    [
      'what it hands to a promise',
      ['var p=Promise.resolve(m).then(()=>1);'],
      ['m'],
      'var p=Promise.resolve(m).then(()=>1);',
    ],
    ['the target of a proxy', ['var p=new Proxy(m,{});'], ['m'], 'var p=new Proxy(m,{});'],
    [
      'the call method of a local function',
      ['function own(){return m}', 'var p=own.call(null);'],
      ['own.call()'],
      'var p=own.call(null);',
    ],
    [
      'a method of an object it hands to a call',
      ['var p=run({go(){return m}});'],
      ['m'],
      'var p=run({go(){return m}});',
    ],
    [
      'a local function that runs the callback through a function declared in a block',
      ['function now(f){{function r(){return f()}return r()}}', 'var p=now(()=>m);'],
      ['m'],
      'var p=now(()=>m);',
    ],
    [
      'a local function that runs the callback through an arrow it assigns',
      ['function now(f){let r;r=()=>f();return r()}', 'var p=now(()=>m);'],
      ['m'],
      'var p=now(()=>m);',
    ],
    [
      'a local function that runs the callback through a method of its object',
      ['function now(f){return{r(){return f()}}.r()}', 'var p=now(()=>m);'],
      ['m'],
      'var p=now(()=>m);',
    ],
    [
      'a local function that runs the callback from its rest parameter',
      ['function now(...f){return f[0]()}', 'var p=now(()=>m);'],
      ['m'],
      'var p=now(()=>m);',
    ],
    [
      'a local function that runs the callback and holds a BigInt',
      ['function now(f){return f()+1n}', 'var p=now(()=>m);'],
      ['m'],
      'var p=now(()=>m);',
    ],
    [
      'a local function that runs the callback from its arguments',
      ['function now(){return arguments[0]()}', 'var p=now(()=>m);'],
      ['m'],
      'var p=now(()=>m);',
    ],
    [
      'the result of a local function that defers the callback, called on the spot',
      ['function later(load){let v;return()=>v??=load()}', 'var p=later(()=>m)();'],
      ['m'],
      'var p=later(()=>m)();',
    ],
    [
      'the result of a function of a chunk outside the cycle that defers the callback, called on the spot',
      ['import{later as l}from"./s.js";', 'var p=l(()=>m)();'],
      ['m'],
      'var p=l(()=>m)();',
    ],
    [
      'a local function that keeps the callback in an array and runs it from there',
      ['function keep(f){const r=[f];return r[0]()}', 'var p=keep(()=>m);'],
      ['m'],
      'var p=keep(()=>m);',
    ],
    [
      'a constructor of a local class that runs the callback it is handed',
      ['class C{constructor(f){this.v=f()}}', 'var p=new C(()=>m);'],
      ['m'],
      'var p=new C(()=>m);',
    ],
    [
      'a method of a local object it hands, in a variable, to a function it cannot resolve',
      ['var o={f(){return m}};', 'var p=make(o);'],
      ['o.f()'],
      'var p=make(o);',
    ],
    [
      'a method of a local object it hands, in a variable, to a local function that calls it',
      ['var o={f(){return m}};', 'function make(d){return d.f()}', 'var p=make(o);'],
      ['o.f()'],
      'var p=make(o);',
    ],
    [
      'a method of a local object it hands to a local function and calls through the result',
      ['var o={f(){return m}};', 'function make(d){return()=>d.f()}', 'var p=make(o)();'],
      ['o.f()'],
      'var p=make(o)();',
    ],
    [
      'a method of a local object it hands to a function of a chunk outside the cycle that calls it',
      ['import{call as c}from"./s.js";', 'var o={f(){return m}};', 'var p=c(o);'],
      ['o.f()'],
      'var p=c(o);',
    ],
    [
      'a local function that hands the callback to another, after an earlier call with another callback',
      [
        'function now(f){return f()}',
        'function w(f){return now(f)}',
        'w(()=>1);',
        'var p=w(()=>m);',
      ],
      ['m'],
      'var p=w(()=>m);',
    ],
    [
      'a local function that assigns a module variable the callback of an earlier call',
      ['var g;', 'function c(f){g=()=>f()}', 'c(()=>m);', 'var p=g();'],
      ['m'],
      'var p=g();',
    ],
  ])(
    'names a statement that reads a binding of its cycle through %s',
    (_, statements, names, statement) => {
      expect(ran(statements)).toEqual([['p.js', names, statement]])
    },
  )

  it.each([
    [
      'lazily declared in the chunk',
      ['function n(e){let t;return()=>t??=e().catch(e=>{throw t=void 0,e})}', 'var p=n(()=>m);'],
    ],
    ['a callback of then', ['var p=Promise.resolve().then(()=>m);']],
    ['a callback of catch', ['var p=Promise.resolve().catch(()=>m);']],
    ['a callback of finally', ['var p=Promise.resolve().finally(()=>m);']],
    ['a timer', ['setTimeout(()=>m);', 'setInterval(()=>m);']],
    ['a microtask', ['queueMicrotask(()=>m);']],
    ['the handler of a proxy', ['var p=new Proxy({},{get(){return m}});']],
    ['a method that only reads', ['var o={f(){return m},g(){return 1}};', 'var p=o.g();']],
    ['a method of a local class it never calls', ['class C{g(){return m}}', 'var p=new C();']],
    [
      'a function it calls that only returns another',
      ['function own(){return()=>m}', 'var p=own();'],
    ],
    [
      'the constructor of a local class whose other static method it calls',
      ['class C{constructor(){this.v=m}static g(){return 1}}', 'var p=C.g();'],
    ],
    [
      'a local function that defers the callback but is not lazily',
      ['function later(load){let v;return()=>v??=load()}', 'var p=later(()=>m);'],
    ],
    [
      'a function of a chunk outside the cycle that defers the callback but is not lazily',
      ['import{later as l}from"./s.js";', 'var p=l(()=>m);'],
    ],
    [
      'a local function that ignores the callback it is handed',
      ['function one(){return 1}', 'var p=one(()=>m);'],
    ],
    [
      'the constructor of a local class whose parameter shadows it',
      ['class C{constructor(m){this.v=m}}', 'var p=new C(1);'],
    ],
    [
      'the constructor of a local class whose local shadows it',
      ['class C{constructor(){const m=1;this.v=m}}', 'var p=new C();'],
    ],
    [
      'a method of a local object it hands, in a variable, to a local function that defers it',
      ['var o={f(){return m}};', 'function make(d){return()=>d.f()}', 'var p=make(o);'],
    ],
    [
      'a method of a local object it hands to a function of a chunk outside the cycle that defers it',
      ['import{make as k}from"./s.js";', 'var o={f(){return m}};', 'var p=k(o);'],
    ],
  ])('names no statement that reads a binding of its cycle only in %s', (_, statements) => {
    expect(ran(statements)).toEqual([])
  })

  it.each([
    [
      'a function declaration it exports by name',
      'function e(e){let t;return()=>t??=e().catch(e=>{throw t=void 0,e})}export{e as lazily};',
    ],
    [
      'an arrow it exports by name',
      'var e=e=>{let t;return()=>t??=e().catch(e=>{throw t=void 0,e})};export{e as lazily};',
    ],
    [
      'an exported function declaration',
      'export function lazily(e){let t;return()=>t??=e().catch(e=>{throw t=void 0,e})}',
    ],
    [
      'a declaration of another name with other local names',
      'function a(n){let r;return()=>r??=n().catch(o=>{throw r=void 0,o})}export{a as lazily};',
    ],
  ])(
    'names no statement that hands a binding of its cycle to lazily of a chunk outside the cycle, from %s',
    (_, shared) => {
      expect(
        ran(['import{lazily as l}from"./s.js";', 'var p=l(()=>m);'], undefined, shared),
      ).toEqual([])
    },
  )

  const LAZILY_CHUNK =
    'export function lazily(e){let t;return()=>t??=e().catch(e=>{throw t=void 0,e})}'

  it.each([
    ['the result it calls on the spot', ['var p=l(()=>m)();'], ['m'], 'var p=l(()=>m)();'],
    [
      'the result it calls on the spot through a sequence',
      ['var p=(0,l(()=>m))();'],
      ['m'],
      'var p=(0,l(()=>m))();',
    ],
    [
      'the result it holds in a variable and calls',
      ['var g=l(()=>m);', 'var p=g();'],
      ['g()'],
      'var p=g();',
    ],
    [
      'the result of a local loader it holds in a variable and calls',
      ['function load(){return m}', 'var g=l(load);', 'var p=g();'],
      ['g()'],
      'var p=g();',
    ],
    ['the result it hands to a call', ['var p=f(l(()=>m));'], ['m'], 'var p=f(l(()=>m));'],
    [
      'the result it assigns to a variable and calls',
      ['var g;', 'g=l(()=>m);', 'var p=g();'],
      ['g()'],
      'var p=g();',
    ],
    [
      'the result it holds in a property and calls as a method',
      ['var o={g:l(()=>m)};', 'var p=o.g();'],
      ['o.g()'],
      'var p=o.g();',
    ],
    [
      'the result it assigns to a property and calls as a method',
      ['var o={};', 'o.g=l(()=>m);', 'var p=o.g();'],
      ['o.g()'],
      'var p=o.g();',
    ],
    [
      'the result it holds under another name and calls',
      ['var g=l(()=>m),h=g;', 'var p=h();'],
      ['h()'],
      'var p=h();',
    ],
    [
      'the result it holds in a variable and calls through a sequence',
      ['var g=l(()=>m);', 'var p=(0,g)();'],
      ['g()'],
      'var p=(0,g)();',
    ],
    [
      'the result it spreads into a call',
      ['var g=l(()=>m);', 'var p=f(...[g]);'],
      ['g()'],
      'var p=f(...[g]);',
    ],
    [
      'the result it holds in a variable and hands to a call',
      ['var g=l(()=>m);', 'var p=f(g);'],
      ['g()'],
      'var p=f(g);',
    ],
    [
      'the result a function holds and calls when it runs',
      ['function c(){const g=l(()=>m);return g()}', 'var p=c();'],
      ['c()'],
      'var p=c();',
    ],
    [
      'the result a function holds in a property and calls when it runs',
      ['function c(){let o;o={g:l(()=>m)};return o.g()}', 'var p=c();'],
      ['c()'],
      'var p=c();',
    ],
    [
      'the result a function holds and hands to a call when it runs',
      ['function c(){var g=l(()=>m);return[...f(g)]}', 'var p=c();'],
      ['c()'],
      'var p=c();',
    ],
    [
      'the result a function holds and calls from a handler it hands to a call when it runs',
      ['function c(){const k=l(()=>m);return make({load:()=>k()})}', 'var p=c();'],
      ['c()'],
      'var p=c();',
    ],
    [
      'the result of a parameter that shadows lazily',
      ['function c(l){const g=l(()=>m);return 1}', 'var p=c(f);'],
      ['c()'],
      'var p=c(f);',
    ],
    [
      'the result a function it runs assigns to a variable of the chunk, called later',
      ['var g;', 'function c(){g=l(()=>m)}', 'c();', 'var p=g();'],
      ['g()'],
      'var p=g();',
    ],
    [
      'the result it assigns to a variable only when the variable is empty, and calls',
      ['var g;', 'g??=l(()=>m);', 'var p=g();'],
      ['g()'],
      'var p=g();',
    ],
    [
      'the result a function returns, held in a variable and called',
      ['function mk(){return l(()=>m)}', 'var h=mk();', 'var p=h();'],
      ['h()'],
      'var p=h();',
    ],
    [
      'the result a function it runs assigns to a property of an object of the chunk, called later',
      ['var o={};', 'function c(){o.g=l(()=>m)}', 'c();', 'var p=o.g();'],
      ['o.g()'],
      'var p=o.g();',
    ],
    [
      'a function it runs that holds loaders and hands a handler that calls them to a function it cannot resolve',
      [
        'function c(){const e=l(()=>m);const x={fetch(){return e().then(f=>f)}};return{ops:make({mcp:x})}}',
        'var p=c();',
      ],
      ['c()'],
      'var p=c();',
    ],
  ])(
    'names a statement that reads a binding of its cycle through lazily when it runs %s',
    (_, statements, names, statement) => {
      expect(
        ran(['import{lazily as l}from"./s.js";', ...statements], undefined, LAZILY_CHUNK),
      ).toEqual([['p.js', names, statement]])
    },
  )

  it('names no statement that holds the result of lazily and calls it only inside a function', () => {
    expect(
      ran(
        ['import{lazily as l}from"./s.js";', 'var g=l(()=>m);', 'var p=()=>g();'],
        undefined,
        LAZILY_CHUNK,
      ),
    ).toEqual([])
  })

  it.each([
    [
      'a function it runs that holds loaders and returns handlers that call them',
      [
        'function make(d){const t=l(async()=>d.mcp);return class{fetch(r){return t().then(o=>o.fetch(r))}}}',
        'function c(h){const e=l(()=>m),g=l(async()=>(await h.all(),m)),k=l(()=>m);const x={fetch(r){return e().then(f=>f(r))}};return{fetch:async r=>(await g())(r),queue:async b=>(await k()).queue(b),x,ops:make({mcp:x})}}',
        'var p=c({all:()=>1});',
      ],
    ],
    [
      'a function it runs that assigns a loader to a variable it declares itself',
      ['var g;', 'function c(){var g;g=l(()=>m)}', 'c();', 'var p=g();'],
    ],
    ['a function it runs that holds a loader it never calls', ['var p=(()=>{var g=l(()=>m)})();']],
    ['a loader it hands to then', ['var g=l(()=>m);', 'var p=Promise.resolve().then(g);']],
    [
      'a function it runs whose parameter shadows a loader of the chunk',
      ['var g=l(()=>m);', 'function c(g){return g()}', 'var p=c(1);'],
    ],
  ])(
    'names no statement that reads a binding of its cycle through lazily in %s',
    (_, statements) => {
      expect(
        ran(['import{lazily as l}from"./s.js";', ...statements], undefined, LAZILY_CHUNK),
      ).toEqual([])
    },
  )

  it.each([
    ['a parameter of the same name', ['function c(m){return m}', 'var p=c(1);'], []],
    [
      'a parameter named as a timer',
      ['function c(setTimeout){return setTimeout(()=>m)}', 'var p=c(f);'],
      [['p.js', ['c()'], 'var p=c(f);']],
    ],
    [
      'a let of the same name in a block',
      ['function c(){{let m=1}return m}', 'var p=c();'],
      [['p.js', ['c()'], 'var p=c();']],
    ],
  ])(
    'names a statement that runs a function reading a binding of its cycle only where %s does not shadow it',
    (_, statements, reads) => {
      expect(ran(statements)).toEqual(reads)
    },
  )

  it('takes an exported function declaration of the cycle as hoisted, read only when called', () => {
    const exported = 'export function m(){return p}'

    expect(ran(['var p={get:m};'], exported)).toEqual([])
    expect(ran(['var p=m();'], exported)).toEqual([['p.js', ['m()'], 'var p=m();']])
  })
})

describe('measureBuild', () => {
  it('requires the actual readers in a release build', () => {
    buildFixture()
    expect(() => measureBuild(directory, true)).toThrow(
      'Missing RPC reader /server/src/rpc/methods.ts',
    )
  })

  it('allows the schema checker in the preview only while ordinary queries cannot load it', () => {
    buildFixture()
    const read = (query: string) => {
      write(
        'index.js.map',
        JSON.stringify({
          sources: ['/repo/packages/server/src/rpc/methods.ts'],
          sourcesContent: ["import('../ops/candidate.ts')" + query],
        }),
      )
      write(
        'assets/lazy.js.map',
        JSON.stringify({
          sources: [
            '/repo/packages/server/src/ops/candidate.ts',
            '/repo/packages/server/src/ops/where.ts',
            '/repo/node_modules/@cfworker/json-schema/index.js',
          ],
        }),
      )
      const budget = {
        ...BUDGETS,
        lazyPackages: { ...BUDGETS.lazyPackages, packages: ['@cfworker/json-schema'] },
        lazySources: { ...BUDGETS.lazySources, files: [] },
      }
      return checkBudgets(measureBuild(directory), budget).map((v) => v.rule)
    }
    expect(read('')).toEqual([])
    expect(read("; type X = typeof import('../ops/where.ts')")).toEqual([])
    expect(read('; import(`../ops/where.ts`)')).toEqual(['read-imports-write'])
    expect(read("; import('../ops/where.ts')")).toEqual(['read-imports-write'])
  })

  it('keeps the menu and block editors out of the published reader', () => {
    const editors = ['menus', 'blocks', 'block-types', 'move', 'unpublish', 'schedule-unpublish']
    const modules: ModuleSize[] = editors.map((name) => ({
      ...module(name, false, [], ['/repo/packages/server/src/ops/' + name + '.ts']),
      read: 'published',
    }))
    expect(
      checkBudgets(measurement(1, 1, [...PLACED, ...modules]), BUDGETS).filter(
        (v) => v.rule === 'read-imports-write',
      ).length,
    ).toBe(editors.length)
  })

  it('finds a write pulled in by a lazy RPC read through its static imports only', () => {
    buildFixture()
    write(
      '.vite/manifest.json',
      JSON.stringify({
        main: { file: 'index.js', dynamicImports: ['parts'] },
        parts: { file: 'assets/shared.js', imports: ['leaf'], dynamicImports: ['lazy'] },
        leaf: { file: 'assets/leaf.js' },
        lazy: { file: 'assets/lazy.js' },
      }),
    )
    write(
      'index.js.map',
      JSON.stringify({
        sources: ['/repo/packages/server/src/db/reads.ts'],
        sourcesContent: ["import('./future-query.ts')"],
      }),
    )
    write(
      'assets/shared.js.map',
      JSON.stringify({ sources: ['/repo/packages/server/src/db/future-query.ts'] }),
    )
    write('assets/leaf.js.map', JSON.stringify({ sources: [WRITES] }))
    const found = checkBudgets(measureBuild(directory), BUDGETS)
    expect(found).toEqual([
      {
        rule: 'read-imports-write',
        message: 'An RPC read loads /repo/packages/server/src/db/writes.ts through assets/leaf.js.',
      },
    ])
  })

  it('weighs each module by its gzipped bytes, and the startup and the whole by their sum', () => {
    buildFixture()

    const built = measureBuild(directory)

    expect(built.modules.map((m) => [m.file, m.bytes, m.gzipBytes])).toEqual([
      ['assets/lazy.js', 1000, 29],
      ['assets/leaf.js', 0, 20],
      ['assets/shared.js', 0, 20],
      ['index.js', 0, 20],
    ])
    expect(built.startupGzipBytes).toBe(60)
    expect(built.totalGzipBytes).toBe(89)
  })

  it('counts as startup the main module and the chunks it imports, however deep, and no other', () => {
    buildFixture()

    const built = measureBuild(directory)

    expect(built.main).toBe('index.js')
    expect(built.modules.filter((m) => m.startup).map((m) => m.file)).toEqual([
      'assets/leaf.js',
      'assets/shared.js',
      'index.js',
    ])
    expect(built.modules.filter((m) => !m.startup).map((m) => m.file)).toEqual(['assets/lazy.js'])
  })

  it('places each module in the packages of its source map, and none for its own sources', () => {
    buildFixture()

    const built = measureBuild(directory)

    expect(Object.fromEntries(built.modules.map((m) => [m.file, m.packages]))).toEqual({
      'assets/lazy.js': ['@comark/html', 'comark'],
      'assets/leaf.js': [],
      'assets/shared.js': [],
      'index.js': ['hono'],
    })
  })

  it('resolves the own sources of each module from where its source map sits', () => {
    buildFixture()

    const built = measureBuild(directory)

    expect(Object.fromEntries(built.modules.map((m) => [m.file, m.sources]))).toEqual({
      'assets/lazy.js': [],
      'assets/leaf.js': [],
      'assets/shared.js': [],
      'index.js': [join(directory, '..', '..', 'src', 'index.ts')],
    })
  })

  it('refuses a build with no Vite manifest, or one that does not know its main module', () => {
    write('wrangler.json', JSON.stringify({ main: 'index.js' }))
    write('index.js', '')
    expect(() => measureBuild(directory)).toThrow(
      'does not exist: the build must write its Vite manifest',
    )

    write('.vite/manifest.json', JSON.stringify({ other: { file: 'other.js' } }))
    expect(() => measureBuild(directory)).toThrow('the Vite manifest has no chunk for index.js')
  })
})

describe('measureAdmin', () => {
  it('weighs the scripts and styles of the page as its entry, and every one as the whole', () => {
    write(
      'index.html',
      '<script type="module" src="/admin/assets/a.js"></script><link rel="stylesheet" href="/admin/assets/s.css">',
    )
    write('assets/a.js', 'a')
    write('assets/s.css', 'st')
    write('assets/deep/later.js', 'late')
    write('assets/font.woff2', 'font')

    expect(measureAdmin(directory)).toEqual({ entryGzipBytes: 43, totalGzipBytes: 67 })
  })

  it('refuses a page that names none of its assets', () => {
    write('index.html', '<p></p>')
    write('assets/a.js', 'a')

    expect(() => measureAdmin(directory)).toThrow('loads none of its assets')
  })
})

describe('checkAdmin', () => {
  const rules = (entryGzipBytes: number, totalGzipBytes: number) =>
    checkAdmin({ entryGzipBytes, totalGzipBytes }, BUDGETS).map(({ rule }) => rule)

  it('passes the admin at its ceilings, and fails what is a byte over', () => {
    expect(rules(200 * KIB, 900 * KIB)).toEqual([])
    expect(rules(200 * KIB + 1, 900 * KIB)).toEqual(['admin-entry-ceiling'])
    expect(rules(200 * KIB, 900 * KIB + 1)).toEqual(['admin-ceiling'])
  })
})

describe('gzipBytes', () => {
  it('is the size of the gzip stream, which is 20 bytes for nothing', () => {
    expect(gzipBytes(new Uint8Array(0))).toBe(20)
  })

  it('shrinks what repeats, and cannot shrink what does not', () => {
    const noise = new Uint8Array(4096)
    let state = 12345
    for (let at = 0; at < noise.length; at++) {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0
      noise[at] = state >>> 24
    }

    expect(gzipBytes(new TextEncoder().encode('a'.repeat(100_000)))).toBeLessThan(200)
    expect(gzipBytes(noise)).toBeGreaterThan(4096)
  })
})

describe('packageOfSource', () => {
  it.each([
    ['../../node_modules/.pnpm/comark@0.7.0/node_modules/comark/dist/index.js', 'comark'],
    [
      '../../node_modules/.pnpm/@comark+html@0.7.0/node_modules/@comark/html/dist/index.js',
      '@comark/html',
    ],
    ['node_modules/hono/dist/index.js', 'hono'],
    ['/a/node_modules/x/node_modules/y/index.js', 'y'],
  ])('names %s as %s', (source, name) => {
    expect(packageOfSource(source)).toBe(name)
  })

  it.each(['../../src/index.ts', '../../../../packages/core/src/index.ts', 'virtual:entry'])(
    'names no package for %s',
    (source) => {
      expect(packageOfSource(source)).toBeNull()
    },
  )
})

describe('median', () => {
  it('is the middle sample, whatever the order', () => {
    expect(median([5, 1, 3, 2, 4])).toBe(3)
    expect(median([19.6, 16.6, 19.6, 25, 19.6])).toBe(19.6)
    expect(median([7])).toBe(7)
  })

  it('is the mean of the two in the middle for an even number of samples', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5)
  })

  it('refuses nothing to take the median of', () => {
    expect(() => median([])).toThrow('the median of nothing')
  })
})

describe('parseStartupActive', () => {
  const OUTPUT = `
 ⛅️ wrangler 4.149.0
────────────────────
├ Analysing
│ Startup phase analysed
│
│ Bundle: 757.22 KiB / gzip: 238.52 KiB
│
│ Local startup profile:
│   Profile window: 32.3 ms
│   Sampled time: 28.7 ms
│   Active: 19.6 ms (including 3.0 ms garbage collection)
│   Idle: 9.1 ms
│   Samples: 13
`

  it('reads the active time, not the window or the idle time', () => {
    expect(parseStartupActive(OUTPUT)).toBe(19.6)
  })

  it('refuses an output without it, and shows the output', () => {
    expect(() => parseStartupActive('Startup phase analysed\n')).toThrow(
      'wrangler check startup printed no "Active: <n> ms" line:\nStartup phase analysed',
    )
  })
})
