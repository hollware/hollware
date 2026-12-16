import { join } from 'node:path'
import { API, SymbolFlags } from 'typescript/unstable/sync'
import type { Checker, Project, Symbol as CheckerSymbol } from 'typescript/unstable/sync'
import { parseSync } from 'vite-plus'
import type { TextFile } from '../guards/types.ts'
import { identifierRoles } from './ast.ts'
import { REPO_ROOT, readText, repoFiles } from './repo.ts'

export type Origin =
  | { kind: 'module'; module: string; entry: string; name: string }
  | { kind: 'source'; file: string; at: number | undefined }
  | { kind: 'global' }

export interface Bindings {
  origin: (file: string, at: number) => Origin
  member: (file: string, at: number) => Origin
  text: (file: string) => string | undefined
}

interface FileSymbols {
  at: Map<number, CheckerSymbol | undefined>
  declared: Map<number, number>
}

const BUNDLED_LIBRARIES = /^(?:typescript|@typescript\/.*)$/

const NODE_MODULES = /\/node_modules\/((?:@[^/]+\/)?[^/]+)\/(?!.*\/node_modules\/)/

export class BindingResolver {
  private api: API | undefined
  private readonly virtual = new Map<string, string>()
  private config: string | undefined
  private generation = 0

  open(files: readonly TextFile[], options: { virtual: boolean }): Bindings {
    const previous = [...this.virtual.keys()]
    this.virtual.clear()
    const texts = new Map<string, string>()
    for (const file of files) {
      texts.set(file.path, file.text)
      if (options.virtual) this.virtual.set(join(REPO_ROOT, file.path), file.text)
    }
    this.generation += 1
    const config = join(REPO_ROOT, `tsconfig.bindings-${this.generation}.json`)
    this.virtual.set(
      config,
      JSON.stringify({
        extends: './tsconfig.base.json',
        compilerOptions: {
          types: ['node'],
          jsx: 'react-jsx',
          allowJs: true,
          noUnusedLocals: false,
          noUnusedParameters: false,
        },
        files: files.map((file) => file.path),
      }),
    )
    const api = this.connect()
    const snapshot = api.updateSnapshot({
      openProjects: [config],
      ...(this.config === undefined ? {} : { closeProjects: [this.config] }),
      fileChanges: { changed: [...previous, ...this.virtual.keys()] },
    })
    this.config = config
    const project = snapshot.getProject(config)
    if (project === undefined) throw new Error(`no project for ${config}`)
    return this.bindingsOf(project, texts)
  }

  close(): void {
    this.api?.close()
    this.api = undefined
  }

  private connect(): API {
    if (this.api !== undefined) return this.api
    const virtual = this.virtual
    const directories = (): Set<string> => {
      const found = new Set<string>()
      for (const path of virtual.keys()) {
        for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) {
          found.add(path.slice(0, at))
        }
      }
      return found
    }
    this.api = new API({
      cwd: REPO_ROOT,
      fs: {
        readFile: (name) => virtual.get(name),
        fileExists: (name) => (virtual.has(name) ? true : undefined),
        directoryExists: (name) => (directories().has(name) ? true : undefined),
      },
    })
    return this.api
  }

  private bindingsOf(project: Project, texts: ReadonlyMap<string, string>): Bindings {
    const checker: Checker = project.checker
    const known = new Map<string, string>()
    for (const path of [...repoFiles(), ...texts.keys()]) {
      known.set(join(REPO_ROOT, path).toLowerCase(), path)
    }
    const text = (file: string): string | undefined => {
      const held = texts.get(file)
      if (held !== undefined) return held
      if (!known.has(join(REPO_ROOT, file).toLowerCase())) return undefined
      try {
        return readText(file)
      } catch {
        return undefined
      }
    }
    const files = new Map<string, FileSymbols>()
    const symbolsOf = (file: string): FileSymbols | undefined => {
      const cached = files.get(file)
      if (cached !== undefined) return cached
      const source = text(file)
      if (source === undefined) return undefined
      const roles = identifierRoles(parseSync(file, source).program)
      const declared = [...roles.declared]
      const document = join(REPO_ROOT, file)
      const shorthand = roles.references.filter((node) => roles.shorthands.has(node.start))
      const all = [
        ...new Set([
          ...declared,
          ...roles.references
            .filter((node) => !roles.shorthands.has(node.start))
            .map((node) => node.start),
        ]),
      ]
      const symbols = all.length === 0 ? [] : checker.getSymbolAtPosition(document, all)
      const at = new Map<number, CheckerSymbol | undefined>()
      all.forEach((start, index) => at.set(start, symbols[index]))
      for (const node of shorthand) {
        at.set(
          node.start,
          checker.resolveName(node.name, SymbolFlags.Value, { document, position: node.start }),
        )
      }
      const names = new Map<number, number>()
      for (const start of declared) {
        const symbol = at.get(start)
        if (symbol === undefined) continue
        if (!names.has(symbol.id)) names.set(symbol.id, start)
      }
      const result = { at, declared: names }
      files.set(file, result)
      return result
    }
    const origins = new Map<number, Origin>()
    const originOf = (symbol: CheckerSymbol): Origin => {
      const cached = origins.get(symbol.id)
      if (cached !== undefined) return cached
      let target = symbol
      let exported = symbol.name
      if ((symbol.flags & SymbolFlags.Alias) !== 0) {
        target = checker.getAliasedSymbol(symbol)
        exported = target.name
        const own = symbol.declarations[0]?.path
        let step: CheckerSymbol | undefined =
          own !== undefined && NODE_MODULES.test(own) ? undefined : symbol
        if (step === undefined) exported = symbol.name
        for (let depth = 0; step !== undefined && depth < 16; depth += 1) {
          const next: CheckerSymbol | undefined = checker.getImmediateAliasedSymbol(step)
          const path = next?.declarations[0]?.path
          if (next !== undefined && path !== undefined && NODE_MODULES.test(path)) {
            exported = next.name
            break
          }
          step = next !== undefined && (next.flags & SymbolFlags.Alias) !== 0 ? next : undefined
        }
      }
      const declaration = target.declarations[0]
      let origin: Origin = { kind: 'global' }
      if (declaration !== undefined && !checker.isUnknownSymbol(target)) {
        const match = NODE_MODULES.exec(declaration.path)
        const module = match?.[1]
        const file = known.get(declaration.path.toLowerCase())
        if (match !== null && module !== undefined && !BUNDLED_LIBRARIES.test(module)) {
          const entry = declaration.path.slice(match.index + match[0].length)
          origin = { kind: 'module', module, entry, name: exported }
        } else if (file !== undefined && !file.endsWith('.d.ts')) {
          const declared = symbolsOf(file)?.declared
          origin = {
            kind: 'source',
            file,
            at: declared?.get(target.id),
          }
        }
      }
      origins.set(symbol.id, origin)
      return origin
    }
    const members = new Map<string, Origin>()
    return {
      text,
      member: (file, at) => {
        const key = `${file}:${at}`
        const cached = members.get(key)
        if (cached !== undefined) return cached
        const symbol =
          text(file) === undefined
            ? undefined
            : checker.getSymbolAtPosition(join(REPO_ROOT, file), at)
        const origin: Origin = symbol === undefined ? { kind: 'global' } : originOf(symbol)
        members.set(key, origin)
        return origin
      },
      origin: (file, at) => {
        const symbol = symbolsOf(file)?.at.get(at)
        return symbol === undefined ? { kind: 'global' } : originOf(symbol)
      },
    }
  }
}
