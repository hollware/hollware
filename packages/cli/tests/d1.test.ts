import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

import { chooseTarget, query, resolveDatabase, runFile } from '../src/d1.ts'
import { CliError, UsageError } from '../src/errors.ts'
import { d1, d1Failed, failed, fakeWrangler, ok } from './support/fake-wrangler.ts'
import { tempDirs, CLOUDFLARE_CONFIG } from './support/project.ts'

const temp = tempDirs()

describe('chooseTarget', () => {
  it('chooses the local database unless told otherwise', () => {
    expect(chooseTarget({})).toBe('local')
    expect(chooseTarget({ local: true })).toBe('local')
    expect(chooseTarget({ remote: true })).toBe('remote')
  })

  it('refuses both flags together', () => {
    expect(() => chooseTarget({ local: true, remote: true })).toThrow(UsageError)
    expect(() => chooseTarget({ local: true, remote: true })).toThrow(
      '--local and --remote cannot be used together: choose one.',
    )
  })
})

const configWithEnv = (env: string) => `import { bindings, defineConfig } from 'cf/config'

export default defineConfig({
  worker: { name: 'x', compatibilityDate: '2026-10-06', env: { ${env} } },
})
`

describe('resolveDatabase reads the binding DB of cloudflare.config.ts', () => {
  it('finds DB in the env of the worker', async () => {
    const cwd = temp.make({ 'cloudflare.config.ts': CLOUDFLARE_CONFIG })
    expect(await resolveDatabase({ cwd, mode: undefined }, undefined)).toBe('DB')
  })

  it('finds DB among several bindings', async () => {
    const cwd = temp.make({
      'cloudflare.config.ts': configWithEnv(
        "CONTENT: bindings.d1({ name: 'content' }), DB: bindings.d1({ name: 'x' })",
      ),
    })
    expect(await resolveDatabase({ cwd, mode: undefined }, undefined)).toBe('DB')
  })

  it.each([
    [
      'there is no file',
      {},
      (cwd: string) =>
        `there is no cloudflare.config.ts in ${cwd}. Run hollware from the directory of the project.`,
    ],
    [
      'there is only a wrangler.jsonc',
      { 'wrangler.jsonc': '{ "name": "x" }' },
      (cwd: string) =>
        `${cwd} has wrangler.jsonc but no cloudflare.config.ts: Hollware 3 reads cloudflare.config.ts, as @cloudflare/vite-plugin 2 does. Run "hollware convert-config" to convert it.`,
    ],
    [
      'the config has no D1 database',
      { 'cloudflare.config.ts': configWithEnv('KV: bindings.kv()') },
      () =>
        "cloudflare.config.ts has no D1 database. Add the binding DB: bindings.d1({ name: '<name>' }) to the env of its worker (the starter has it), or name the database with --database <name>.",
    ],
    [
      'the only bindings have other names',
      {
        'cloudflare.config.ts': configWithEnv(
          "CONTENT: bindings.d1({ name: 'c' }), LOGS: bindings.d1({ name: 'l' })",
        ),
      },
      () =>
        'cloudflare.config.ts has no D1 binding named "DB" (it has CONTENT, LOGS). Rename the binding, or choose one with --database <name or binding>.',
    ],
    [
      'the config defines no worker',
      {
        'cloudflare.config.ts':
          "import { defineConfig } from 'cf/config'\n\nexport default defineConfig({})\n",
      },
      () => 'cloudflare.config.ts could not be loaded: it defines no worker',
    ],
  ])('says what to do when %s', async (_when, files, message) => {
    const cwd = temp.make(files)
    await expect(resolveDatabase({ cwd, mode: undefined }, undefined)).rejects.toThrow(
      new CliError(message(cwd)),
    )
  })

  it('takes --database as it is and reads no file', async () => {
    const cwd = temp.make()
    expect(await resolveDatabase({ cwd, mode: undefined }, 'my-other-db')).toBe('my-other-db')
    const withConfig = temp.make({ 'cloudflare.config.ts': CLOUDFLARE_CONFIG })
    expect(await resolveDatabase({ cwd: withConfig, mode: undefined }, 'my-other-db')).toBe(
      'my-other-db',
    )
  })

  it('refuses a --database that wrangler would take for an option', async () => {
    await expect(resolveDatabase({ cwd: temp.make(), mode: undefined }, '--local')).rejects.toThrow(
      UsageError,
    )
  })
})

describe('query', () => {
  it('runs wrangler d1 execute with --json and returns the rows of each statement', async () => {
    const wrangler = fakeWrangler(d1([{ id: 'blog' }], [], [{ id: 'a' }, { id: 'b' }]))
    const rows = await query(wrangler.run, 'DB', 'local', 'SELECT 1; SELECT 2; SELECT 3;')
    expect(rows).toEqual([[{ id: 'blog' }], [], [{ id: 'a' }, { id: 'b' }]])
    expect(wrangler.calls.map((call) => call.args)).toEqual([
      ['d1', 'execute', 'DB', '--local', '--json', '--command', 'SELECT 1; SELECT 2; SELECT 3;'],
    ])
  })

  it('names the target in the arguments', async () => {
    const wrangler = fakeWrangler(d1([]))
    await query(wrangler.run, 'my-db', 'remote', 'SELECT 1')
    expect(wrangler.calls[0]?.args).toEqual([
      'd1',
      'execute',
      'my-db',
      '--remote',
      '--json',
      '--command',
      'SELECT 1',
    ])
  })
})

describe('runFile', () => {
  it('runs a SQL file in one execute', async () => {
    const directory = temp.make({ 'init.sql': 'SELECT 1;\nSELECT 2;\n' })
    const file = join(directory, 'init.sql')
    const wrangler = fakeWrangler(d1([], []))
    await runFile(wrangler.run, 'DB', 'remote', file)
    expect(wrangler.calls.map(({ args, sql }) => ({ args, sql }))).toEqual([
      {
        args: ['d1', 'execute', 'DB', '--remote', '--json', '--file', file],
        sql: 'SELECT 1;\nSELECT 2;\n',
      },
    ])
  })
})

describe('an answer after a warning of wrangler', () => {
  it('is read from the line that opens its JSON', async () => {
    const wrangler = fakeWrangler(
      ok(
        '▲ [WARNING] Please add "services" to "env.demo".\n\n[{"results":[{"n":1}],"success":true}]',
      ),
    )

    expect(await query(wrangler.run, 'DB', 'remote', 'SELECT 1 AS n')).toEqual([[{ n: 1 }]])
  })
})

describe('a failed query', () => {
  it.each([
    [
      'says why, from the JSON error of wrangler',
      d1Failed('UNIQUE constraint failed: sites.id: SQLITE_CONSTRAINT'),
      'wrangler could not run the SQL: UNIQUE constraint failed: sites.id: SQLITE_CONSTRAINT',
    ],
    [
      'says why, from the [ERROR] of wrangler, without its colors',
      failed(
        '\u001B[31m✘ \u001B[41;31m[\u001B[41;97mERROR\u001B[41;31m]\u001B[0m \u001B[1mNo config\u001B[0m\n',
      ),
      'wrangler could not run the SQL: No config',
    ],
    [
      'tells how to create the tables when they are missing',
      d1Failed('no such table: users: SQLITE_ERROR'),
      'the database has no Hollware tables yet. Run "hollware migrate --local" first.',
    ],
    [
      'rejects an answer that is not JSON',
      ok('Executed 1 command'),
      'wrangler did not answer with JSON: Executed 1 command',
    ],
    [
      'rejects an answer with another shape',
      ok('{"results":[]}'),
      'wrangler answered with JSON that has an unexpected shape.',
    ],
    [
      'rejects a statement that did not succeed',
      ok('[{"results":[],"success":false}]'),
      'wrangler reported that a statement did not succeed.',
    ],
  ])('%s', async (_what, answer, message) => {
    const wrangler = fakeWrangler(answer)
    await expect(query(wrangler.run, 'DB', 'local', 'SELECT 1')).rejects.toThrow(
      new CliError(message),
    )
  })

  it('names the target and the database in the command that creates the tables', async () => {
    const wrangler = fakeWrangler(d1Failed('no such table: tokens: SQLITE_ERROR'))
    await expect(query(wrangler.run, 'blog-db', 'remote', 'SELECT 1')).rejects.toThrow(
      new CliError(
        'the database has no Hollware tables yet. Run "hollware migrate --remote --database blog-db" first.',
      ),
    )
  })
})
