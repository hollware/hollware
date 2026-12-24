import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseFlags } from '../args.ts'
import { planProject, writeProject } from '../convert/project.ts'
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
  'It also takes the tools of a new project: their versions and the scripts in package.json, the',
  'generated types in tsconfig.json and src/env.d.ts, and .cloudflare/ in .gitignore. It never',
  'lowers a version nor replaces a script of your own, and it leaves vite.config.ts and',
  'vitest.config.ts to you: it prints what each of them needs.',
  '',
  'Options:',
  '  --dry-run  Print the files it would write, and write nothing',
  '  --help     Show this help',
].join('\n')

export const CONFIG_FILE = 'cloudflare.config.ts'

export const TOOLING_FILE = 'wrangler.config.ts'

const SOURCES = ['wrangler.jsonc', 'wrangler.json']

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
  const project = planProject(io.cwd)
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
    for (const file of project.files) io.out(`${file.path}: ${file.summary}.`)
    if (project.steps.length > 0) io.out(['Change by hand:', ...project.steps].join('\n'))
    io.out(`Nothing was written. Without --dry-run, ${name} is removed.`)
    return 0
  }
  const sourceText = readFileSync(source, 'utf8')
  if (existing === undefined) writeFileSync(target, config)
  if (tooling !== undefined && existingTooling === undefined) writeFileSync(toolingFile, tooling)
  writeProject(io.cwd, project)
  const moved = moveLocalState(io.cwd, parseJsonc(sourceText))
  rmSync(source)
  io.out(
    [
      `Wrote ${CONFIG_FILE}${tooling === undefined ? '' : ` and ${TOOLING_FILE}`} from ${name}, and removed ${name}.`,
      ...moved,
      ...project.files.map((file) => `${file.path}: ${file.summary}.`),
      '',
      ...(project.steps.length === 0 ? [] : ['Change by hand:', ...project.steps, '']),
      'Then install the dependencies again, run "hollware migrate --local" and your tests, and',
      '"hollware deploy". If npm answers ERESOLVE, delete package-lock.json and node_modules first.',
      'Guide: https://hollware.com/docs/upgrade/',
    ].join('\n'),
  )
  return 0
}
