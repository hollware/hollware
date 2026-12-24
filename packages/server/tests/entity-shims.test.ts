import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vite-plus/test'
import * as shims from '../src/entity-shims.ts'

const resolveThrough = (specifiers: readonly string[]): string =>
  specifiers.reduce(
    (from, specifier) => createRequire(from).resolve(specifier),
    fileURLToPath(import.meta.resolve('../../core/package.json')),
  )

const bundled = async (
  through: readonly string[] = ['markdown-exit/core'],
): Promise<Record<string, string>> => {
  const path = resolveThrough(['comark/core', ...through, 'character-entities'])
  const module: { characterEntities: Record<string, string> } = await import(
    pathToFileURL(path).href
  )
  return module.characterEntities
}

function encode(entities: Record<string, string>): string {
  const names = new Map<string, string[]>()
  for (const [name, text] of Object.entries(entities)) {
    names.set(text, [...(names.get(text) ?? []), name])
  }
  let previous = 0
  return [...names]
    .map(([text, own]) => ({ points: Array.from(text, (char) => char.codePointAt(0) ?? 0), own }))
    .sort(
      (a, b) => (a.points[0] ?? 0) - (b.points[0] ?? 0) || (a.points[1] ?? 0) - (b.points[1] ?? 0),
    )
    .map(({ points: [first = 0, second], own }) => {
      const step = first - previous
      previous = first
      const code = step === 1 ? '' : step.toString(36)
      const more = second === undefined ? '' : `+${second.toString(36)}`
      const sorted = own.sort((a, b) => b.length - a.length || (a < b ? -1 : 1))
      return `${code}${more} ${sorted.join(' ')}`
    })
    .join(',')
}

describe('the character references Markdown gets from @hollware/server/entity-shims', () => {
  it('answers every name the parser of Markdown would read, with the same text, and no other', async () => {
    expect(shims.characterEntities).toStrictEqual(await bundled())
    expect(shims.characterEntities).toStrictEqual(await bundled([]))
    expect(Object.keys(shims.characterEntities)).toHaveLength(2125)
    expect(shims.characterEntities).toMatchObject({
      copy: '©',
      Afr: '𝔄',
      NotEqualTilde: '≂̸',
      fjlig: 'fj',
      nbsp: '\u00a0',
    })
  })

  it('exports the one name the parser and Comark import', () => {
    const parser = resolveThrough(['comark/core', 'markdown-exit/core'])
    const shared = /from "\.\/(index\.core-[^"]+)"/.exec(readFileSync(parser, 'utf8'))?.[1] ?? ''
    const comark = dirname(resolveThrough(['comark/core']))
    const source = [join(dirname(parser), shared), join(comark, 'internal/entities.js')]
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n')
    expect(
      [...source.matchAll(/import ([^;]*) from ["']character-entities["']/g)].map(
        ([, names]) => names,
      ),
    ).toStrictEqual(['{ characterEntities }', '{ characterEntities }'])
    expect(Object.keys(shims)).toStrictEqual(['characterEntities'])
  })

  it('stores the table as this encoding writes it', async () => {
    const source = readFileSync(
      fileURLToPath(import.meta.resolve('../src/entity-shims.ts')),
      'utf8',
    )
    expect(source).toContain(`'${encode(await bundled())}'`)
  })
})
