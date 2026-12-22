import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createBuilder, loadConfigFromFile } from 'vite-plus'
import { afterAll, describe, expect, it } from 'vite-plus/test'
import { measureBuild } from './check-budgets.ts'

const root = resolve(import.meta.dirname, '../apps/playground')
const outDirs: string[] = []

afterAll(() => {
  for (const outDir of outDirs) rmSync(outDir, { recursive: true, force: true })
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

describe('the playground built twice through one Vite config', () => {
  it('plans each build through the same lazyChunks() from its own context object, with no chunk cycle and the same lazy chunks', async () => {
    const loaded = await loadConfigFromFile(
      { command: 'build', mode: 'production' },
      join(root, 'vite.config.ts'),
      root,
      'silent',
    )
    if (loaded === null) throw new Error(`${root}/vite.config.ts did not load`)
    const output = loaded.config.build?.rolldownOptions?.output
    const splitting = isRecord(output) ? output.codeSplitting : undefined
    const groups = isRecord(splitting) && Array.isArray(splitting.groups) ? splitting.groups : []
    const lazy: unknown = groups.find(
      (group) => isRecord(group) && typeof group.name === 'function',
    )
    if (!isRecord(lazy) || typeof lazy.name !== 'function') {
      throw new Error('the playground names no codeSplitting group with a function')
    }
    const name: unknown = lazy.name
    const contexts: Set<unknown>[] = []
    const asked: string[][] = []
    lazy.name = (id: unknown, graph: unknown): unknown => {
      const seen = contexts.at(-1)
      if (isRecord(graph) && seen !== undefined && !seen.has(graph)) {
        const lookup: unknown = graph.getModuleInfo
        graph.getModuleInfo = (module: string): unknown => {
          asked.at(-1)?.push(module)
          return typeof lookup === 'function' ? Reflect.apply(lookup, graph, [module]) : null
        }
      }
      seen?.add(graph)
      return typeof name === 'function' ? Reflect.apply(name, lazy, [id, graph]) : null
    }
    const measured = []
    for (let build = 0; build < 2; build += 1) {
      const outDir = mkdtempSync(join(tmpdir(), 'playground-rebuild-'))
      outDirs.push(outDir)
      contexts.push(new Set())
      asked.push([])
      const builder = await createBuilder(
        {
          ...loaded.config,
          root,
          configFile: false,
          logLevel: 'silent',
          build: { ...loaded.config.build, outDir, manifest: true, sourcemap: 'hidden' },
        },
        null,
      )
      await builder.buildApp()
      const [worker] = readdirSync(outDir)
      if (worker === undefined) throw new Error(`the build wrote nothing to ${outDir}`)
      measured.push(measureBuild(join(outDir, worker)))
    }
    expect(contexts.map((seen) => seen.size)).toEqual([1, 1])
    const [first, second] = contexts.map((seen) => [...seen][0])
    expect(first).not.toBe(second)
    expect(asked.map((ids) => ids.length)).toEqual(asked.map((ids) => new Set(ids).size))
    expect(asked[0]?.length).toBeGreaterThan(300)
    expect(asked[1]?.length).toBe(asked[0]?.length)
    expect(measured.map((build) => build.cycles)).toEqual([[], []])
    const [one, other] = measured.map(
      (build) => build.modules.filter((module) => !module.startup).length,
    )
    expect(one).toBe(other)
    expect(one).toBeGreaterThanOrEqual(8)
    expect(one).toBeLessThanOrEqual(14)
  })
})
