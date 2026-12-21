import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseFlags } from '../args.ts'
import { moveLocalState } from '../convert/state.ts'
import { convertWrangler } from '../convert/wrangler.ts'
import { CliError } from '../errors.ts'
import type { Io } from '../io.ts'
import { parseJsonc } from '../jsonc.ts'

export const CONVERT_CONFIG_USAGE = [
  'Usage: hollware convert-config [--dry-run]',
  '',
  'Converts the wrangler.jsonc of the project in the current directory to cloudflare.config.ts,',
  'which @cloudflare/vite-plugin 2 reads, and removes wrangler.jsonc. Each Wrangler environment',
  'becomes the Vite mode of its name; the comments stay above what they described. Wrangler',
  'settings of its own (send_metrics, alias, ...) go to wrangler.config.ts. The migrations of the',
  'D1 binding "DB" are those @hollware/server ships, which hollware migrate applies, so their',
  'migrations_dir is not kept. The local state of .wrangler/state moves to .cloudflare/state, where',
  'vp dev keeps it now, and each local database keeps its content. Running it again changes nothing.',
  '',
  'Options:',
  '  --dry-run  Print the files it would write, and write nothing',
  '  --help     Show this help',
].join('\n')

export const CONFIG_FILE = 'cloudflare.config.ts'

export const TOOLING_FILE = 'wrangler.config.ts'

const SOURCES = ['wrangler.jsonc', 'wrangler.json']

const NEXT_STEPS = [
  'Next, as a project create-hollware makes now has them:',
  '  - add cf as a devDependency, and give package.json the scripts "types": "cf workers types"',
  '    and "check": "cf workers types && vp check";',
  '  - tsconfig.json: "./.cloudflare/types/index.d.ts" in types instead of',
  '    "./worker-configuration.d.ts", which you can delete; src/env.d.ts narrows SITES to',
  "    DurableObjectNamespace<import('./worker.ts').SiteStore>;",
  '  - vite.config.ts: the dev override of cloudflare() sets env bindings of cloudflare.config.ts;',
  '  - .gitignore: add .cloudflare/.',
  'Then apply the migrations of the new release: "hollware migrate --local".',
  'Guide: https://hollware.com/docs/upgrade/',
].join('\n')

function read(file: string): string | undefined {
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined
}

export function convertConfig(argv: readonly string[], io: Io): number {
  const { values } = parseFlags({
    args: [...argv],
    allowPositionals: false,
    options: { 'dry-run': { type: 'boolean' }, help: { type: 'boolean' } },
  })
  if (values.help === true) {
    io.out(CONVERT_CONFIG_USAGE)
    return 0
  }
  const target = join(io.cwd, CONFIG_FILE)
  const name = SOURCES.find((candidate) => existsSync(join(io.cwd, candidate)))
  if (name === undefined) {
    if (existsSync(target)) {
      io.out(`The project already uses ${CONFIG_FILE}: there is nothing to convert.`)
      return 0
    }
    const toml = existsSync(join(io.cwd, 'wrangler.toml'))
    throw new CliError(
      toml
        ? 'wrangler.toml is not read: convert it to wrangler.jsonc first, or use "cf migrate --wrangler-config wrangler.toml".'
        : `there is neither wrangler.jsonc nor ${CONFIG_FILE} in ${io.cwd}: run hollware convert-config in the directory of the project.`,
    )
  }
  const source = join(io.cwd, name)
  const { config, tooling } = convertWrangler(readFileSync(source, 'utf8'), name)
  const toolingFile = join(io.cwd, TOOLING_FILE)
  const existing = read(target)
  if (existing !== undefined && existing !== config) {
    throw new CliError(
      `${CONFIG_FILE} exists already and differs from what ${name} converts to: compare them, keep one, and remove the other.`,
    )
  }
  const existingTooling = read(toolingFile)
  if (tooling !== undefined && existingTooling !== undefined && existingTooling !== tooling) {
    throw new CliError(
      `${TOOLING_FILE} exists already and differs from the Wrangler settings of ${name}: merge them by hand.`,
    )
  }
  if (values['dry-run'] === true) {
    io.out(`${CONFIG_FILE}:\n${config}`)
    if (tooling !== undefined) io.out(`${TOOLING_FILE}:\n${tooling}`)
    io.out(`Nothing was written. Without --dry-run, ${name} is removed.`)
    return 0
  }
  const sourceText = readFileSync(source, 'utf8')
  if (existing === undefined) writeFileSync(target, config)
  if (tooling !== undefined && existingTooling === undefined) writeFileSync(toolingFile, tooling)
  rmSync(source)
  const moved = moveLocalState(io.cwd, parseJsonc(sourceText))
  io.out(
    [
      `Wrote ${CONFIG_FILE}${tooling === undefined ? '' : ` and ${TOOLING_FILE}`} from ${name}, and removed ${name}.`,
      ...moved,
      '',
      NEXT_STEPS,
    ].join('\n'),
  )
  return 0
}
