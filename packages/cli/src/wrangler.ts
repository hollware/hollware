import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  CONFIG_FILE,
  readProjectConfig,
  STATE_DIRECTORY,
  writeDerivedConfig,
  type ProjectConfig,
} from './cloudflare-config.ts'
import { CliError } from './errors.ts'

/** What a run of wrangler left behind. */
export interface WranglerResult {
  /** The exit code; 1 when wrangler was killed by a signal. */
  code: number
  stdout: string
  stderr: string
}

/** Runs the project's wrangler with these arguments, from the project directory. */
export type RunWrangler = (args: readonly string[]) => Promise<WranglerResult>

export function findWrangler(cwd: string): string | undefined {
  return findBin(cwd, 'wrangler')
}

export function findBin(cwd: string, name: string): string | undefined {
  let directory = cwd
  for (;;) {
    const candidate = join(directory, 'node_modules', '.bin', name)
    if (existsSync(candidate)) return candidate
    const parent = dirname(directory)
    if (parent === directory) return undefined
    directory = parent
  }
}

const MISSING_WRANGLER = (cwd: string) =>
  `wrangler is not installed in ${cwd} or any directory above it. Install it in the project (for example "pnpm add -D wrangler") and run hollware from the project directory.`

export function createWranglerRunner(cwd: string): RunWrangler {
  return createBinRunner(cwd, 'wrangler', MISSING_WRANGLER(cwd))
}

export function createProjectWranglerRunner(
  cwd: string,
  mode: () => string | undefined,
  env?: Readonly<Record<string, string | undefined>>,
): RunWrangler {
  const run = createBinRunner(cwd, 'wrangler', MISSING_WRANGLER(cwd), env)
  let project: Promise<ProjectConfig | undefined> | undefined
  let written: number | undefined
  return async (args) => {
    const now = statSync(join(cwd, CONFIG_FILE), { throwIfNoEntry: false })?.mtimeMs
    if (project === undefined || now !== written) project = readProjectConfig(cwd, mode())
    written = now
    const config = await project
    if (config === undefined) return run(args)
    const local = args.includes('--local')
    const file = writeDerivedConfig(cwd, config, local)
    return run([
      ...args,
      '--config',
      file,
      ...(local ? ['--persist-to', join(cwd, STATE_DIRECTORY)] : []),
    ])
  }
}

export function createCfRunner(cwd: string): RunWrangler {
  return createBinRunner(
    cwd,
    'cf',
    `cf is not installed in ${cwd} or any directory above it. Install it in the project (for example "pnpm add -D cf") and run hollware from the project directory.`,
  )
}

export function createVpRunner(cwd: string): RunWrangler {
  return createBinRunner(
    cwd,
    'vp',
    `vp is not installed in ${cwd} or any directory above it. Install the dependencies of the project (for example "pnpm install") and run hollware from the project directory.`,
  )
}

function createBinRunner(
  cwd: string,
  name: string,
  missing: string,
  env?: Readonly<Record<string, string | undefined>>,
): RunWrangler {
  return (args) => {
    const bin = findBin(cwd, name)
    if (bin === undefined) return Promise.reject(new CliError(missing))
    return new Promise<WranglerResult>((resolve, reject) => {
      const child = spawn(bin, [...args], {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(env === undefined ? {} : { env }),
      })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk
      })
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk
      })
      child.on('error', (error) => {
        reject(new CliError(`could not run ${bin}: ${error.message}`))
      })
      child.on('close', (code, signal) => {
        if (signal !== null) stderr += `\n${name} was stopped by ${signal}`
        resolve({ code: code ?? 1, stdout, stderr })
      })
    })
  }
}

const ANSI = new RegExp(String.raw`\u001B\[[0-9;]*[A-Za-z]`, 'g')

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '')
}

const MAX_REASON = 400

export function failureReason(result: WranglerResult): string {
  const stdout = stripAnsi(result.stdout)
  const stderr = stripAnsi(result.stderr)
  const fromJson = jsonError(stdout.trim()) ?? jsonError(linesOf(stderr).at(-1) ?? '')
  if (fromJson !== undefined) return oneLine(fromJson)
  const raw = stderr.split('\n').map((line) => line.trim())
  for (const [index, line] of raw.entries()) {
    const message = /^\W*\[ERROR\]\s*(.+)$/.exec(line)?.[1]
    if (message === undefined) continue
    const parts = [message]
    for (const next of raw.slice(index + 1)) {
      if (next === '' || /^\W*\[(?:ERROR|WARNING|INFO)\]/.test(next)) break
      parts.push(next)
    }
    return oneLine(parts.join(' '))
  }
  const stderrLines = linesOf(stderr)
  const last = stderrLines.at(-1) ?? linesOf(stdout).at(-1)
  return oneLine(last ?? `wrangler exited with code ${result.code} and printed nothing`)
}

function linesOf(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.includes('Logs were written to'))
}

function jsonError(stdout: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(stdout)
    if (typeof parsed !== 'object' || parsed === null || !('error' in parsed)) return undefined
    const { error } = parsed
    if (typeof error === 'string') return error
    if (typeof error === 'object' && error !== null && 'text' in error) {
      return typeof error.text === 'string' ? error.text : undefined
    }
    if (typeof error === 'object' && error !== null && 'message' in error) {
      return typeof error.message === 'string' ? error.message : undefined
    }
    return undefined
  } catch {
    return undefined
  }
}

function oneLine(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  return collapsed.length > MAX_REASON ? `${collapsed.slice(0, MAX_REASON)}…` : collapsed
}
